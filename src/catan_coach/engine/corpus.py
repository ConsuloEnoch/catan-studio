"""Generate a Corpus of labelled Observations.

Self-play seats one kind of player at the whole table. A replayed Corpus
re-plays a stored Strategy Experiment, or an Arena league. Experiment games
are keyed by seed. League games are keyed by game id, because the four
rotations of a block share a seed.
"""

from __future__ import annotations

import hashlib
import re
import subprocess
from collections.abc import Mapping, Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
import pandas as pd
from catanatron import Color, Game
from catanatron.game import TURNS_LIMIT
from catanatron.players.value import ValueFunctionPlayer

from catan_coach.domain.corpus import (
    DEFAULT_VALIDATION_FRACTION,
    Corpus,
    CorpusSummary,
    Split,
    split_for_game,
)
from catan_coach.domain.experiment import (
    CompletedGame,
    DroppedGame,
    ExperimentPlan,
    ScheduledGame,
    schedule,
)
from catan_coach.domain.league import Entrant, LeaguePlan, league_plan_sha256, scheduled_games
from catan_coach.domain.manifest import (
    MANIFEST_NAME,
    CorpusEntrant,
    CorpusManifest,
    PlayerKind,
    training_refusal,
)
from catan_coach.engine.board import corpus_map
from catan_coach.engine.experiment_store import ExperimentStore, load_plan
from catan_coach.engine.features import feature_vector
from catan_coach.engine.model_player import (
    CORPUS_SEARCH_SIMULATIONS,
    WinProbabilityPlayer,
)
from catan_coach.models.gbdt import GbdtModel, calibration_sidecar

COLORS = (Color.RED, Color.BLUE, Color.WHITE, Color.ORANGE)
_GAMES_DIR = "games"
_DROPPED_DIR = "dropped"
_LEAGUE_GAME_ID = re.compile(r"^c(\d+)-b(\d+)-r([0-3])$")
# Block index stays below this so a cycle cannot collide with the next one.
_MAX_LEAGUE_BLOCK = 1_000_000


@dataclass(frozen=True, slots=True)
class _Job:
    game_id: int
    ply_stride: int
    max_turns: int
    output_dir: str
    seed: int
    validation_fraction: float
    players: str
    model_path: str


def generate_corpus(
    output_dir: Path | str,
    *,
    n_games: int,
    ply_stride: int = 12,
    seed: int = 0,
    workers: int = 1,
    validation_fraction: float = DEFAULT_VALIDATION_FRACTION,
    max_turns: int | None = None,
    players: str = "value",
    model_path: Path | str | None = None,
) -> CorpusSummary:
    if n_games < 1:
        raise ValueError("n_games must be at least 1")
    if ply_stride < 1:
        raise ValueError("ply_stride must be at least 1")
    if workers < 1:
        raise ValueError("workers must be at least 1")
    limit = TURNS_LIMIT if max_turns is None else max_turns
    if limit < 0:
        raise ValueError("max_turns must be non-negative")
    if players not in {"value", "model"}:
        raise ValueError("players must be 'value' or 'model'")
    if players == "model" and (model_path is None or not Path(model_path).is_file()):
        raise ValueError("model self-play needs a saved model file")
    model_file = "" if model_path is None else str(model_path)
    kind: PlayerKind = "model" if players == "model" else "value"
    revision, dirty = _git_identity()
    invocation = CorpusManifest(
        player_kind=kind,
        model_sha256=_file_sha256(Path(model_file)) if kind == "model" else "",
        search_simulations=CORPUS_SEARCH_SIMULATIONS if kind == "model" else 0,
        exploration=kind == "model",
        ply_stride=ply_stride,
        base_seed=seed,
        requested_games=n_games,
        validation_fraction=validation_fraction,
        max_turns=limit,
        git_revision=revision,
        dirty_tree=dirty,
        games_finished=0,
        games_dropped=0,
        drop_rate=0.0,
    )

    root = Path(output_dir)
    (root / _GAMES_DIR).mkdir(parents=True, exist_ok=True)
    (root / _DROPPED_DIR).mkdir(parents=True, exist_ok=True)
    _bind_manifest(root, invocation)

    finished = {int(path.stem) for path in (root / _GAMES_DIR).glob("*.parquet")}
    already_dropped = {
        int(path.name) for path in (root / _DROPPED_DIR).iterdir() if path.name.isdigit()
    }
    jobs = [
        _Job(
            game_id=game_id,
            ply_stride=ply_stride,
            max_turns=limit,
            output_dir=str(root),
            seed=seed,
            validation_fraction=validation_fraction,
            players=players,
            model_path=model_file,
        )
        for game_id in range(seed, seed + n_games)
        if game_id not in finished and game_id not in already_dropped
    ]
    _run(jobs, workers)
    summary = _summarize(root)
    _write_manifest(root, invocation.with_outcomes(summary.games_played, summary.games_dropped))
    return summary


def read_corpora(paths: Sequence[Path | str]) -> Corpus:
    from catan_coach.domain.corpus import combine_corpora

    if not paths:
        raise ValueError("need at least one Corpus")
    return combine_corpora(tuple(read_corpus(path) for path in paths))


def read_corpus(output_dir: Path | str) -> Corpus:
    root = Path(output_dir)
    files = sorted((root / _GAMES_DIR).glob("*.parquet"))
    if not files:
        raise ValueError(f"no Corpus games in {output_dir}")
    require_trainable_corpus(root)
    frame = pd.concat((pd.read_parquet(path) for path in files), ignore_index=True)
    observations = np.asarray(frame["observation"].to_list(), dtype=np.float64)
    return Corpus(
        game_ids=_game_ids(frame["game_id"]),
        plies=frame["ply"].to_numpy(dtype=np.int32),
        seats=np.asarray(frame["seat"].to_numpy(), dtype=np.str_),
        splits=np.asarray(frame["split"].to_numpy(), dtype=np.str_),
        won=frame["won"].to_numpy(dtype=np.float64),
        observations=observations,
    )


def require_trainable_corpus(output_dir: Path | str) -> None:
    """Refuse a Corpus whose manifest is missing or whose drop rate is above 1%."""
    root = Path(output_dir)
    reason = training_refusal(_read_manifest(root))
    if reason is not None:
        raise ValueError(f"{reason}: {root}")


def _bind_manifest(root: Path, invocation: CorpusManifest) -> None:
    existing = _read_manifest(root)
    if existing is None:
        if _has_recorded_games(root):
            raise ValueError(f"Corpus directory {root} has games but no manifest")
        _write_manifest(root, invocation)
        return
    conflicts = existing.resume_conflicts(invocation)
    if conflicts:
        fields = ", ".join(conflicts)
        raise ValueError(f"Corpus manifest disagrees with this invocation ({fields})")


def _read_manifest(root: Path) -> CorpusManifest | None:
    path = root / MANIFEST_NAME
    if not path.is_file():
        return None
    return CorpusManifest.from_json(path.read_text(encoding="utf-8"))


def _write_manifest(root: Path, manifest: CorpusManifest) -> None:
    dest = root / MANIFEST_NAME
    temporary = dest.with_name(f"{dest.name}.tmp")
    temporary.write_text(manifest.to_json(), encoding="utf-8", newline="\n")
    temporary.replace(dest)


def _has_recorded_games(root: Path) -> bool:
    games = root / _GAMES_DIR
    if games.is_dir() and any(games.glob("*.parquet")):
        return True
    dropped = root / _DROPPED_DIR
    return dropped.is_dir() and any(_is_saved_record(path) for path in dropped.iterdir())


def _is_saved_record(path: Path) -> bool:
    name = path.name
    return path.is_file() and not name.startswith(".") and not name.endswith(".tmp")


def _recorded_keys(root: Path) -> set[str]:
    games = root / _GAMES_DIR
    keys = {path.stem for path in games.glob("*.parquet")} if games.is_dir() else set()
    dropped = root / _DROPPED_DIR
    if dropped.is_dir():
        keys.update(path.name for path in dropped.iterdir() if _is_saved_record(path))
    return keys


def _game_ids(column: pd.Series) -> np.ndarray:
    if pd.api.types.is_integer_dtype(column):
        return np.asarray(column.to_numpy(dtype=np.int64))
    return np.asarray([_corpus_game_number(value) for value in column.tolist()], dtype=np.int64)


def _corpus_game_number(value: object) -> int:
    """Integer id for a seed, or for a league game id `c{cycle}-b{block}-r{rotation}`."""
    if isinstance(value, bool):
        raise ValueError(f"Corpus game id {value} is not a seed or a league game")
    if isinstance(value, (int, np.integer)):
        return int(value)
    text = str(value)
    if text.isdigit():
        return int(text)
    match = _LEAGUE_GAME_ID.fullmatch(text)
    if match is None:
        raise ValueError(f"Corpus game id {text} is not a seed or a league game")
    cycle = int(match.group(1))
    block = int(match.group(2))
    if block >= _MAX_LEAGUE_BLOCK:
        raise ValueError(f"league block {block} does not fit in a Corpus game id")
    return cycle * 10_000_000 + block * 10 + int(match.group(3))


def _block_key(game_id: str) -> str:
    match = _LEAGUE_GAME_ID.fullmatch(game_id)
    if match is None:
        raise ValueError(
            f"league game id must be c{{cycle}}-b{{block}}-r{{rotation}}, not {game_id}"
        )
    return f"c{match.group(1)}-b{match.group(2)}"


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            block = handle.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def _git_identity() -> tuple[str, bool]:
    revision = _git_text(["rev-parse", "HEAD"])
    if revision is None:
        return "unknown", False
    status = _git_text(["status", "--porcelain"])
    if status is None:
        return revision, False
    return revision, status != ""


def _git_text(args: list[str]) -> str | None:
    try:
        completed = subprocess.run(
            ["git", *args],
            check=False,
            capture_output=True,
            encoding="utf-8",
        )
    except OSError:
        return None
    if completed.returncode != 0:
        return None
    return completed.stdout.strip()


def _run(jobs: list[_Job], workers: int) -> None:
    if not jobs:
        return
    if workers == 1:
        for job in jobs:
            _play_and_persist(job)
        return
    with ProcessPoolExecutor(max_workers=workers) as pool:
        list(pool.map(_play_and_persist, jobs))


def _play_and_persist(job: _Job) -> None:
    sampled = _sample_game(
        job.game_id,
        job.ply_stride,
        job.max_turns,
        players=job.players,
        model_path=job.model_path,
    )
    root = Path(job.output_dir)
    if sampled is None:
        (root / _DROPPED_DIR / f"{job.game_id:05d}").write_text("")
        return
    winner, samples = sampled
    split = split_for_game(job.game_id, seed=job.seed, validation_fraction=job.validation_fraction)
    dest = root / _GAMES_DIR / f"{job.game_id:05d}.parquet"
    tmp = dest.with_name(f"{dest.name}.tmp")
    _rows_to_frame(job.game_id, split, winner, samples, seed=job.game_id).to_parquet(tmp)
    tmp.replace(dest)


def _sample_game(
    game_id: int,
    ply_stride: int,
    max_turns: int,
    *,
    players: str,
    model_path: str,
) -> tuple[str, list[tuple[int, str, np.ndarray]]] | None:
    game = Game(
        _seat_players(players, model_path, explore=players == "model"),
        seed=game_id,
        catan_map=corpus_map(game_id),
    )
    samples: list[tuple[int, str, np.ndarray]] = []
    ply = 0
    while game.winning_color() is None and game.state.num_turns < max_turns:
        if ply % ply_stride == 0:
            for color in game.state.colors:
                samples.append((ply, color.name, feature_vector(game, color)))
        game.play_tick()
        ply += 1
    winner = game.winning_color()
    if winner is None:
        return None
    return winner.name, samples


_CACHED_MODEL: GbdtModel | None = None
_CACHED_MODEL_PATH = ""


def _seat_players(
    players: str,
    model_path: str,
    *,
    explore: bool = False,
) -> list[ValueFunctionPlayer | WinProbabilityPlayer]:
    if players == "value":
        return [ValueFunctionPlayer(color) for color in COLORS]
    return [
        WinProbabilityPlayer(
            color,
            _load_model(model_path),
            explore=explore,
            search_simulations=CORPUS_SEARCH_SIMULATIONS if explore else 0,
        )
        for color in COLORS
    ]


def _load_model(model_path: str) -> GbdtModel:
    global _CACHED_MODEL, _CACHED_MODEL_PATH
    if _CACHED_MODEL is None or model_path != _CACHED_MODEL_PATH:
        _CACHED_MODEL = GbdtModel.load(model_path)
        _CACHED_MODEL_PATH = model_path
    return _CACHED_MODEL


def _rows_to_frame(
    game_id: int | str,
    split: Split,
    winner: str,
    samples: list[tuple[int, str, np.ndarray]],
    *,
    seed: int,
) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "game_id": [game_id] * len(samples),
            "ply": [ply for ply, _, _ in samples],
            "seat": [seat for _, seat, _ in samples],
            "split": [split] * len(samples),
            "won": [float(seat == winner) for _, seat, _ in samples],
            "seed": [seed] * len(samples),
            "observation": [observation.tolist() for _, _, observation in samples],
        }
    )


def _summarize(root: Path) -> CorpusSummary:
    dropped_dir = root / _DROPPED_DIR
    dropped = (
        len([path for path in dropped_dir.iterdir() if _is_saved_record(path)])
        if dropped_dir.exists()
        else 0
    )
    files = list((root / _GAMES_DIR).glob("*.parquet"))
    empty_rates = {color.name: 0.0 for color in COLORS}
    if not files:
        return CorpusSummary(
            games_played=0,
            games_dropped=dropped,
            rows_written=0,
            win_rate_by_seat=empty_rates,
        )
    winners: dict[int, str] = {}
    rows = 0
    for path in files:
        frame = pd.read_parquet(path, columns=["game_id", "seat", "won"])
        rows += len(frame)
        won = frame.loc[frame["won"] == 1]
        if won.empty:
            continue
        winners[_corpus_game_number(won["game_id"].iloc[0])] = str(won["seat"].iloc[0])
    played = len(winners)
    win_rate = dict(empty_rates)
    if played:
        for winner in winners.values():
            win_rate[winner] += 1.0 / played
    return CorpusSummary(
        games_played=played,
        games_dropped=dropped,
        rows_written=rows,
        win_rate_by_seat=win_rate,
    )


class ReplayMismatch(ValueError):
    """A replayed game did not reproduce its stored Strategy Experiment game."""


@dataclass(frozen=True, slots=True)
class _ReplayJob:
    scheduled: ScheduledGame
    expected: CompletedGame | DroppedGame
    ply_stride: int
    output_dir: str
    base_seed: int
    validation_fraction: float
    record_key: str
    split_key: int | str
    row_id: int | str


def replay_experiment_corpus(
    experiment_dir: Path | str,
    output_dir: Path | str,
    *,
    model_path: Path | str,
    ply_stride: int = 12,
    workers: int = 1,
    validation_fraction: float = DEFAULT_VALIDATION_FRACTION,
) -> CorpusSummary:
    """Replay a stored candidate-versus-opponent experiment into a Corpus.

    Every Seat at the table is sampled, the candidate's included, and labelled
    with whether that Seat won. A game is written only after its winner,
    candidate Seat, Ply count, and Turn count match the stored document; any
    mismatch raises `ReplayMismatch` and stops the run. `model_path` must hash
    to the frozen candidate model, and its calibration sidecar to the frozen
    sidecar; only the path is rebound to this checkout.
    """
    if ply_stride < 1:
        raise ValueError("ply_stride must be at least 1")
    if workers < 1:
        raise ValueError("workers must be at least 1")
    stored_root = Path(experiment_dir)
    plan = _rebind_candidate(load_plan(stored_root), Path(model_path))
    scheduled = schedule(plan)
    expected = _stored_outcomes(stored_root, plan, scheduled)
    revision, dirty = _git_identity()
    candidate_hash = plan.candidate.model_hash
    if candidate_hash is None:
        raise ValueError("the stored candidate has no frozen model")
    invocation = CorpusManifest(
        player_kind="mixed",
        model_sha256=candidate_hash,
        search_simulations=plan.candidate.search_simulations,
        exploration=plan.candidate.explore,
        ply_stride=ply_stride,
        base_seed=plan.base_seed,
        requested_games=len(scheduled),
        validation_fraction=validation_fraction,
        max_turns=plan.rules.turn_limit,
        git_revision=revision,
        dirty_tree=dirty,
        games_finished=0,
        games_dropped=0,
        drop_rate=0.0,
        opponent=plan.opponent.kind,
    )
    root = Path(output_dir)
    (root / _GAMES_DIR).mkdir(parents=True, exist_ok=True)
    (root / _DROPPED_DIR).mkdir(parents=True, exist_ok=True)
    _bind_manifest(root, invocation)
    recorded = _recorded_keys(root)
    jobs = [
        _ReplayJob(
            scheduled=game,
            expected=expected[game.seed],
            ply_stride=ply_stride,
            output_dir=str(root),
            base_seed=plan.base_seed,
            validation_fraction=validation_fraction,
            record_key=f"{game.seed:05d}",
            split_key=game.seed,
            row_id=game.seed,
        )
        for game in scheduled
        if f"{game.seed:05d}" not in recorded
    ]
    _run_replay_jobs(jobs, workers)
    summary = _summarize(root)
    _write_manifest(root, invocation.with_outcomes(summary.games_played, summary.games_dropped))
    return summary


def replay_league_corpus(
    league_dir: Path | str,
    output_dir: Path | str,
    *,
    model_paths: Mapping[str, Path] | None = None,
    ply_stride: int = 12,
    workers: int = 1,
    validation_fraction: float = DEFAULT_VALIDATION_FRACTION,
) -> CorpusSummary:
    """Replay a stored Arena league into a Corpus.

    Every Seat is sampled and labelled with whether that Seat won. Games and
    files are keyed by game id, so the four same-seed rotations of a block all
    survive. The train/validation draw is by block (`c{cycle}-b{block}`), from
    the plan's base seed. A game is written only after its winner, Ply count,
    and Turn count match the store. Model Entrants keep their frozen files
    when those files still hash to the frozen hashes; `model_paths` rebinds an
    Entrant by name, and that file must hash to the frozen model.
    """
    if ply_stride < 1:
        raise ValueError("ply_stride must be at least 1")
    if workers < 1:
        raise ValueError("workers must be at least 1")
    from catan_coach.engine.arena import LeagueStore

    store = LeagueStore.load(Path(league_dir))
    plan = store.plan
    rebound = _rebind_league(plan, model_paths)
    scheduled = scheduled_games(rebound, store.source)
    expected = _league_outcomes(store.read_outcomes(), scheduled)
    revision, dirty = _git_identity()
    invocation = CorpusManifest(
        player_kind="mixed",
        model_sha256="",
        search_simulations=0,
        exploration=False,
        ply_stride=ply_stride,
        base_seed=plan.base_seed,
        requested_games=len(scheduled),
        validation_fraction=validation_fraction,
        max_turns=plan.rules.turn_limit,
        git_revision=revision,
        dirty_tree=dirty,
        games_finished=0,
        games_dropped=0,
        drop_rate=0.0,
        opponent="",
        league_name=plan.name,
        league_plan_sha256=league_plan_sha256(plan),
        entrants=tuple(_corpus_entrant(entrant) for entrant in plan.entrants),
    )
    root = Path(output_dir)
    (root / _GAMES_DIR).mkdir(parents=True, exist_ok=True)
    (root / _DROPPED_DIR).mkdir(parents=True, exist_ok=True)
    _bind_manifest(root, invocation)
    recorded = _recorded_keys(root)
    jobs = [
        _ReplayJob(
            scheduled=game,
            expected=expected[game.result_key],
            ply_stride=ply_stride,
            output_dir=str(root),
            base_seed=plan.base_seed,
            validation_fraction=validation_fraction,
            record_key=game.result_key,
            split_key=_block_key(game.result_key),
            row_id=game.result_key,
        )
        for game in scheduled
        if game.result_key not in recorded
    ]
    _run_replay_jobs(jobs, workers)
    summary = _summarize(root)
    _write_manifest(root, invocation.with_outcomes(summary.games_played, summary.games_dropped))
    return summary


def _run_replay_jobs(jobs: Sequence[_ReplayJob], workers: int) -> None:
    if not jobs:
        return
    if workers == 1:
        for job in jobs:
            _replay_and_persist(job)
        return
    with ProcessPoolExecutor(max_workers=workers) as pool:
        list(pool.map(_replay_and_persist, jobs))


def _rebind_candidate(plan: ExperimentPlan, model_path: Path) -> ExperimentPlan:
    candidate = plan.candidate
    if candidate.kind != "model":
        raise ValueError("the stored candidate is not a model Policy")
    if plan.opponent.kind == "model":
        raise ValueError("the stored opponent is a model; replay a mixed table only")
    if candidate.declared_preferences:
        raise ValueError("the stored candidate declares preferences")
    if not model_path.is_file():
        raise ValueError(f"missing model file {model_path}")
    if _file_sha256(model_path) != candidate.model_hash:
        raise ValueError(f"{model_path} is not the stored candidate model")
    sidecar_path: str | None = None
    if candidate.sidecar_hash is not None:
        sidecar = calibration_sidecar(model_path)
        if not sidecar.is_file() or _file_sha256(sidecar) != candidate.sidecar_hash:
            raise ValueError(f"{sidecar} is not the stored candidate's calibration sidecar")
        sidecar_path = str(sidecar.resolve())
    rebound = replace(candidate, model_path=str(model_path.resolve()), sidecar_path=sidecar_path)
    return replace(plan, candidate=rebound)


def _stored_outcomes(
    root: Path,
    plan: ExperimentPlan,
    scheduled: Sequence[ScheduledGame],
) -> dict[int, CompletedGame | DroppedGame]:
    stored = ExperimentStore(root, plan).read_outcomes()
    by_key = {result.result_key: result for result in stored}
    outcomes: dict[int, CompletedGame | DroppedGame] = {}
    for game in scheduled:
        result = by_key.get(game.result_key)
        if result is None:
            raise ValueError(f"stored experiment has no result for seed {game.seed}")
        if result.seed != game.seed or result.candidate_seat != game.candidate_seat:
            raise ReplayMismatch(f"stored result {game.result_key} is not seed {game.seed}")
        outcomes[game.seed] = result
    if len(by_key) != len(scheduled):
        raise ValueError("stored experiment holds results outside its schedule")
    return outcomes


def _replay_and_persist(job: _ReplayJob) -> None:
    from catan_coach.engine.experiment import play_scheduled_game

    samples: list[tuple[int, str, np.ndarray]] = []

    def observe(ply: int, game: Game) -> None:
        if ply % job.ply_stride == 0:
            for color in game.state.colors:
                samples.append((ply, color.name, feature_vector(game, color)))

    result = play_scheduled_game(job.scheduled, observe)
    _require_same_game(result, job.expected)
    root = Path(job.output_dir)
    if isinstance(result, DroppedGame):
        (root / _DROPPED_DIR / job.record_key).write_text("")
        return
    winner = Color(result.seats[result.winner].seat_name).name
    split = split_for_game(
        job.split_key, seed=job.base_seed, validation_fraction=job.validation_fraction
    )
    dest = root / _GAMES_DIR / f"{job.record_key}.parquet"
    tmp = dest.with_name(f"{dest.name}.tmp")
    _rows_to_frame(job.row_id, split, winner, samples, seed=job.scheduled.seed).to_parquet(tmp)
    tmp.replace(dest)


def _league_outcomes(
    stored: Sequence[CompletedGame | DroppedGame],
    scheduled: Sequence[ScheduledGame],
) -> dict[str, CompletedGame | DroppedGame]:
    by_key = {result.result_key: result for result in stored}
    outcomes: dict[str, CompletedGame | DroppedGame] = {}
    for game in scheduled:
        result = by_key.get(game.result_key)
        if result is None:
            raise ValueError(f"stored league has no result for {game.result_key}")
        if result.seed != game.seed or result.candidate_seat != game.candidate_seat:
            raise ReplayMismatch(f"stored result {game.result_key} is not seed {game.seed}")
        outcomes[game.result_key] = result
    if len(by_key) != len(scheduled):
        raise ValueError("stored league holds results outside its schedule")
    return outcomes


def _rebind_league(plan: LeaguePlan, model_paths: Mapping[str, Path] | None) -> LeaguePlan:
    overrides = dict(model_paths or {})
    known = {entrant.name for entrant in plan.entrants}
    unknown = sorted(set(overrides) - known)
    if unknown:
        raise ValueError(f"unknown Entrant {unknown[0]}")
    return replace(
        plan,
        entrants=tuple(
            _rebind_entrant(entrant, overrides.get(entrant.name)) for entrant in plan.entrants
        ),
    )


def _rebind_entrant(entrant: Entrant, override: Path | None) -> Entrant:
    if entrant.kind != "model":
        if override is not None:
            raise ValueError(f"{entrant.name} is not a model Entrant")
        return entrant
    if entrant.model_path is None or entrant.model_hash is None:
        raise ValueError(f"{entrant.name} has no frozen model")
    model_file = Path(override) if override is not None else Path(entrant.model_path)
    if not model_file.is_file():
        raise ValueError(f"missing model file {model_file}")
    if _file_sha256(model_file) != entrant.model_hash:
        raise ValueError(f"{model_file} is not the frozen model for {entrant.name}")
    sidecar_path = entrant.sidecar_path
    if entrant.sidecar_hash is not None:
        if sidecar_path is None:
            raise ValueError(f"{entrant.name} has a sidecar hash and no sidecar path")
        # An overridden model brings its sidecar along, as the experiment replay does.
        sidecar = calibration_sidecar(model_file) if override is not None else Path(sidecar_path)
        if not sidecar.is_file() or _file_sha256(sidecar) != entrant.sidecar_hash:
            raise ValueError(f"{sidecar} is not the frozen sidecar for {entrant.name}")
        sidecar_path = str(sidecar.resolve())
    return replace(
        entrant,
        model_path=str(model_file.resolve()),
        sidecar_path=sidecar_path,
    )


def _corpus_entrant(entrant: Entrant) -> CorpusEntrant:
    return CorpusEntrant(
        name=entrant.name,
        kind=entrant.kind,
        search_simulations=entrant.search_simulations,
        explore=entrant.explore,
        model_hash=entrant.model_hash or "",
        sidecar_hash=entrant.sidecar_hash or "",
        depth=entrant.depth,
        preferences=tuple((item.category, item.delta) for item in entrant.declared_preferences),
    )


def _require_same_game(
    replayed: CompletedGame | DroppedGame,
    stored: CompletedGame | DroppedGame,
) -> None:
    def outcome(result: CompletedGame | DroppedGame) -> tuple[object, ...]:
        winner = result.winner if isinstance(result, CompletedGame) else None
        return (result.seed, winner, result.candidate_seat, result.plies, result.turns)

    if outcome(replayed) != outcome(stored):
        raise ReplayMismatch(
            f"seed {stored.seed} replayed as (seed, winner, candidate seat, plies, turns) "
            f"{outcome(replayed)}, stored {outcome(stored)}"
        )
