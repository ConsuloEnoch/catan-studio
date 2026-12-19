import React, {
  useState,
  useRef,
  useEffect,
  useContext,
  useCallback,
} from "react";
import memoize from "fast-memoize";
import { Button } from "@mui/material";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import AccountBalanceIcon from "@mui/icons-material/AccountBalance";
import BuildIcon from "@mui/icons-material/Build";
import NavigateNextIcon from "@mui/icons-material/NavigateNext";
import MenuItem from "@mui/material/MenuItem";
import ClickAwayListener from "@mui/material/ClickAwayListener";
import Grow from "@mui/material/Grow";
import Paper from "@mui/material/Paper";
import Popper from "@mui/material/Popper";
import MenuList from "@mui/material/MenuList";
import SimCardIcon from "@mui/icons-material/SimCard";
import { useParams } from "react-router-dom";
import { useSnackbar } from "notistack";

import Hidden from "../components/Hidden";
import Prompt from "../components/Prompt";
import ResourceCards from "../components/ResourceCards";
import ResourceSelector from "../components/ResourceSelector";
import DiscardPlannerDialog from "../components/DiscardPlannerDialog";
import TradeDecision from "../components/TradeDecision";
import TradeOfferDialog from "../components/TradeOfferDialog";
import { dispatchSnackbar } from "../components/Snackbar";
import { resourceName, useLocale } from "../i18n";
import { store } from "../store";
import ACTIONS from "../actions";
import type {
  GameAction,
  LiveAnalysis,
  MaritimeTradeAction,
  ResourceCard,
} from "../utils/api.types";
import { getHumanColor, playerKey } from "../utils/stateUtils";
import { postAction } from "../utils/apiClient";
import { useDiscardBatchSubmission } from "../hooks/useDiscardBatchSubmission";
import { RESOURCE_ORDER } from "../utils/resources";
import {
  emptyCounts,
  offerTradeAction,
  type ResourceCounts,
} from "../utils/trade";

import "./ActionsToolbar.scss";

function PlayButtons({ analysis }: { analysis?: LiveAnalysis | null }) {
  const { gameId } = useParams();
  const { locale, isZh } = useLocale();
  if (!gameId) {
    return null;
  }
  const { state, dispatch } = useContext(store);
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();
  const [resourceSelectorOpen, setResourceSelectorOpen] = useState(false);
  const [discardPlannerOpen, setDiscardPlannerOpen] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const { isSubmitting, submitDiscardBatch } = useDiscardBatchSubmission();

  const stateIndex = state.gameState!.state_index;
  const carryOutAction = useCallback(
    memoize((action?: GameAction) => async () => {
      const gameState = await postAction(gameId, stateIndex, action);
      dispatch({ type: ACTIONS.SET_GAME_STATE, data: gameState });
      dispatchSnackbar(enqueueSnackbar, closeSnackbar, gameState, locale);
    }),
    [enqueueSnackbar, closeSnackbar, gameId, stateIndex, dispatch, locale],
  );

  const {
    gameState,
    isPlayingMonopoly,
    isPlayingYearOfPlenty,
    isRoadBuilding,
  } = state;
  if (gameState === null) {
    return null;
  }
  const key = playerKey(gameState, gameState.current_color);
  const isRoll =
    gameState.current_prompt === "PLAY_TURN" &&
    !gameState.player_state[`${key}_HAS_ROLLED`];
  const isDiscard = gameState.current_prompt === "DISCARD";
  const isMoveRobber = gameState.current_prompt === "MOVE_ROBBER";
  const isPlayingDevCard =
    isPlayingMonopoly || isPlayingYearOfPlenty || isRoadBuilding;
  const playableDevCardTypes = new Set(
    gameState.current_playable_actions
      .filter((action) => action[1].startsWith("PLAY"))
      .map((action) => action[1]),
  );
  const humanColor = getHumanColor(gameState);
  const discardActionType =
    gameState.current_playable_actions.find(
      (action) => action[1] === "DISCARD_RESOURCE",
    )?.[1] ?? "DISCARD_RESOURCE";
  const setIsPlayingMonopoly = useCallback(() => {
    dispatch({ type: ACTIONS.SET_IS_PLAYING_MONOPOLY });
  }, [dispatch]);
  const getDiscardResourceCounts = useCallback(() => {
    return RESOURCE_ORDER.reduce(
      (counts, resource) => {
        const inHand = gameState.player_state[`${key}_${resource}_IN_HAND`];
        if (typeof inHand === "number" && inHand > 0) {
          counts[resource] = inHand;
        }
        return counts;
      },
      {} as Partial<Record<ResourceCard, number>>,
    );
  }, [gameState.player_state, key]);
  const getValidYearOfPlentyOptions = useCallback(() => {
    return gameState.current_playable_actions
      .filter((action) => action[1] === "PLAY_YEAR_OF_PLENTY")
      .map((action) => action[2]);
  }, [gameState.current_playable_actions]);
  const handleResourceSelection = useCallback(
    async (selectedResources: ResourceCard | ResourceCard[]) => {
      setResourceSelectorOpen(false);
      let nextGameState;
      let action: GameAction;
      if (isPlayingMonopoly) {
        action = [
          humanColor,
          "PLAY_MONOPOLY",
          selectedResources as ResourceCard,
        ];
        nextGameState = await postAction(gameId, stateIndex, action);
      } else if (isPlayingYearOfPlenty) {
        action = [
          humanColor,
          "PLAY_YEAR_OF_PLENTY",
          selectedResources as [ResourceCard] | [ResourceCard, ResourceCard],
        ];
        nextGameState = await postAction(gameId, stateIndex, action);
      } else {
        return;
      }
      dispatch({ type: ACTIONS.SET_GAME_STATE, data: nextGameState });
      dispatchSnackbar(enqueueSnackbar, closeSnackbar, nextGameState, locale);
    },
    [
      gameId,
      stateIndex,
      humanColor,
      dispatch,
      enqueueSnackbar,
      closeSnackbar,
      isPlayingMonopoly,
      isPlayingYearOfPlenty,
      locale,
    ],
  );
  const handleOpenResourceSelector = useCallback(() => {
    setResourceSelectorOpen(true);
  }, []);
  const handleOpenDiscardPlanner = useCallback(() => {
    setDiscardPlannerOpen(true);
  }, []);
  const handleDiscardSelection = useCallback(
    async (resources: ResourceCard[]) => {
      setDiscardPlannerOpen(false);
      const nextGameState = await submitDiscardBatch({
        discardActionType,
        gameId,
        stateIndex,
        humanColor,
        resources,
      });
      dispatch({ type: ACTIONS.SET_GAME_STATE, data: nextGameState });
      dispatchSnackbar(enqueueSnackbar, closeSnackbar, nextGameState, locale);
    },
    [
      discardActionType,
      gameId,
      stateIndex,
      humanColor,
      submitDiscardBatch,
      dispatch,
      enqueueSnackbar,
      closeSnackbar,
      locale,
    ],
  );
  const setIsPlayingYearOfPlenty = useCallback(() => {
    dispatch({ type: ACTIONS.SET_IS_PLAYING_YEAR_OF_PLENTY });
  }, [dispatch]);
  const playRoadBuilding = useCallback(async () => {
    const action: GameAction = [humanColor, "PLAY_ROAD_BUILDING", null];
    const next = await postAction(gameId, stateIndex, action);
    dispatch({ type: ACTIONS.PLAY_ROAD_BUILDING });
    dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
    dispatchSnackbar(enqueueSnackbar, closeSnackbar, next, locale);
  }, [gameId, stateIndex, dispatch, enqueueSnackbar, closeSnackbar, humanColor, locale]);
  const playKnightCard = useCallback(async () => {
    const action: GameAction = [humanColor, "PLAY_KNIGHT_CARD", null];
    const next = await postAction(gameId, stateIndex, action);
    dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
    dispatchSnackbar(enqueueSnackbar, closeSnackbar, next, locale);
  }, [gameId, stateIndex, dispatch, enqueueSnackbar, closeSnackbar, humanColor, locale]);

  const useItems = [
    {
      label: isZh ? "垄断卡" : "Monopoly",
      disabled: !playableDevCardTypes.has("PLAY_MONOPOLY"),
      onClick: setIsPlayingMonopoly,
    },
    {
      label: isZh ? "丰收年" : "Year of Plenty",
      disabled: !playableDevCardTypes.has("PLAY_YEAR_OF_PLENTY"),
      onClick: setIsPlayingYearOfPlenty,
    },
    {
      label: isZh ? "修路卡" : "Road Building",
      disabled: !playableDevCardTypes.has("PLAY_ROAD_BUILDING"),
      onClick: playRoadBuilding,
    },
    {
      label: isZh ? "骑士卡" : "Knight",
      disabled: !playableDevCardTypes.has("PLAY_KNIGHT_CARD"),
      onClick: playKnightCard,
    },
  ];

  const buildActionTypes = new Set(
    gameState.is_initial_build_phase
      ? []
      : gameState.current_playable_actions
          .filter(
            (action) =>
              action[1].startsWith("BUY") || action[1].startsWith("BUILD"),
          )
          .map((a) => a[1]),
  );
  const buyDevCard = useCallback(async () => {
    const action: GameAction = [humanColor, "BUY_DEVELOPMENT_CARD", null];
    const next = await postAction(gameId, stateIndex, action);
    dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
    dispatchSnackbar(enqueueSnackbar, closeSnackbar, next, locale);
  }, [gameId, stateIndex, dispatch, enqueueSnackbar, closeSnackbar, humanColor, locale]);
  const setIsBuildingSettlement = useCallback(() => {
    dispatch({ type: ACTIONS.SET_IS_BUILDING_SETTLEMENT });
  }, [dispatch]);
  const setIsBuildingCity = useCallback(() => {
    dispatch({ type: ACTIONS.SET_IS_BUILDING_CITY });
  }, [dispatch]);
  const toggleBuildingRoad = useCallback(() => {
    dispatch({ type: ACTIONS.TOGGLE_BUILDING_ROAD });
  }, [dispatch]);

  const buildItems = [
    {
      label: isZh ? "购买发展卡" : "Development Card",
      disabled: !buildActionTypes.has("BUY_DEVELOPMENT_CARD"),
      onClick: buyDevCard,
    },
    {
      label: isZh ? "升级城市" : "City",
      disabled: !buildActionTypes.has("BUILD_CITY"),
      onClick: setIsBuildingCity,
    },
    {
      label: isZh ? "建造村庄" : "Settlement",
      disabled: !buildActionTypes.has("BUILD_SETTLEMENT"),
      onClick: setIsBuildingSettlement,
    },
    {
      label: isZh ? "修建道路" : "Road",
      disabled: !buildActionTypes.has("BUILD_ROAD"),
      onClick: toggleBuildingRoad,
    },
  ];

  const tradeActions = gameState.current_playable_actions.filter(
    (action): action is MaritimeTradeAction => action[1] === "MARITIME_TRADE",
  );
  const hand = RESOURCE_ORDER.reduce((counts, resource) => {
    const value = gameState.player_state[`${key}_${resource}_IN_HAND`];
    counts[resource] = typeof value === "number" ? value : 0;
    return counts;
  }, emptyCounts());
  const canOfferTrade =
    gameState.current_prompt === "PLAY_TURN" &&
    Boolean(gameState.player_state[`${key}_HAS_ROLLED`]) &&
    !gameState.is_initial_build_phase &&
    RESOURCE_ORDER.some((resource) => hand[resource] > 0);
  const decidingTrade =
    gameState.current_prompt === "DECIDE_TRADE" ||
    gameState.current_prompt === "DECIDE_ACCEPTEES";

  const tradeItems = React.useMemo(() => {
    const items = tradeActions.map((action) => {
      const out = action[2]
        .slice(0, 4)
        .filter((r): r is ResourceCard => r !== null);
      const recv = action[2][4];
      const label =
        out.length > 0 && recv
          ? `${out.length} ${resourceName(out[0], locale)} → ${resourceName(recv, locale)}`
          : "";
      return {
        label,
        disabled: false,
        onClick: carryOutAction(action),
      };
    });
    const maritime = items.sort((a, b) => a.label.localeCompare(b.label));
    return canOfferTrade
      ? [
          {
            label: isZh ? "向玩家发起交易…" : "Offer a player trade…",
            disabled: false,
            onClick: () => setOfferOpen(true),
          },
          ...maritime,
        ]
      : maritime;
  }, [tradeActions, carryOutAction, canOfferTrade, locale, isZh]);

  const submitOffer = (giving: ResourceCounts, receiving: ResourceCounts) => {
    setOfferOpen(false);
    void carryOutAction(offerTradeAction(humanColor, giving, receiving))();
  };

  const setIsMovingRobber = useCallback(() => {
    dispatch({ type: ACTIONS.SET_IS_MOVING_ROBBER });
  }, [dispatch]);
  const rollAction = carryOutAction([humanColor, "ROLL", null]);
  const endTurnAction = carryOutAction([humanColor, "END_TURN", null]);

  const primaryLabel = isDiscard
    ? isZh
      ? "弃牌"
      : "DISCARD"
    : isMoveRobber
      ? isZh
        ? "移强盗"
        : "ROB"
      : isPlayingYearOfPlenty || isPlayingMonopoly
        ? isZh
          ? "选资源"
          : "SELECT"
        : isRoll
          ? isZh
            ? "掷骰"
            : "ROLL"
          : isZh
            ? "结束回合"
            : "END";

  return (
    <>
      {decidingTrade && (
        <TradeDecision
          gameState={gameState}
          analysis={analysis}
          onAct={(action) => {
            void carryOutAction(action)();
          }}
        />
      )}
      <OptionsButton
        disabled={playableDevCardTypes.size === 0 || isPlayingDevCard}
        menuListId="use-menu-list"
        icon={<SimCardIcon />}
        items={useItems}
      >
        {isZh ? "发展卡" : "Use"}
      </OptionsButton>
      <OptionsButton
        disabled={buildActionTypes.size === 0 || isPlayingDevCard}
        menuListId="build-menu-list"
        icon={<BuildIcon />}
        items={buildItems}
      >
        {isZh ? "建造" : "Buy"}
      </OptionsButton>
      <OptionsButton
        disabled={tradeItems.length === 0 || isPlayingDevCard || decidingTrade}
        menuListId="trade-menu-list"
        icon={<AccountBalanceIcon />}
        items={tradeItems}
      >
        {isZh ? "交易" : "Trade"}
      </OptionsButton>
      <Button
        className="primary-turn-btn"
        disabled={
          gameState.is_initial_build_phase ||
          isRoadBuilding ||
          isSubmitting ||
          decidingTrade
        }
        variant="contained"
        color="primary"
        startIcon={<NavigateNextIcon />}
        onClick={
          isDiscard
            ? handleOpenDiscardPlanner
            : isMoveRobber
              ? setIsMovingRobber
              : isPlayingYearOfPlenty || isPlayingMonopoly
                ? handleOpenResourceSelector
                : isRoll
                  ? rollAction
                  : endTurnAction
        }
      >
        {primaryLabel}
      </Button>
      <ResourceSelector
        open={resourceSelectorOpen}
        onClose={() => {
          setResourceSelectorOpen(false);
          dispatch({ type: ACTIONS.CANCEL_MONOPOLY });
          dispatch({ type: ACTIONS.CANCEL_YEAR_OF_PLENTY });
        }}
        options={getValidYearOfPlentyOptions()}
        onSelect={handleResourceSelection}
        mode={isPlayingMonopoly ? "monopoly" : "yearOfPlenty"}
      />
      <TradeOfferDialog
        open={offerOpen}
        hand={hand}
        onClose={() => setOfferOpen(false)}
        onOffer={submitOffer}
      />
      <DiscardPlannerDialog
        open={discardPlannerOpen}
        onClose={() => setDiscardPlannerOpen(false)}
        onConfirm={handleDiscardSelection}
        remainingDiscardCount={gameState.current_discard_count}
        discardResourceCounts={getDiscardResourceCounts()}
        submitting={isSubmitting}
      />
    </>
  );
}

export default function ActionsToolbar({
  isBotThinking,
  replayMode,
  analysis,
}: {
  isBotThinking: boolean;
  replayMode: boolean;
  analysis?: LiveAnalysis | null;
}) {
  const { state, dispatch } = useContext(store);
  const { gameState } = state;
  if (gameState === null) {
    return null;
  }
  const openLeftDrawer = useCallback(() => {
    dispatch({
      type: ACTIONS.SET_LEFT_DRAWER_OPENED,
      data: true,
    });
  }, [dispatch]);

  const botsTurn = gameState.bot_colors.includes(gameState.current_color);
  const humanColor = getHumanColor(gameState);
  return (
    <div className="bottom-dock">
      <div className="state-summary">
        <Hidden breakpoint={{ size: "md", direction: "up" }}>
          <Button className="open-drawer-btn" onClick={openLeftDrawer}>
            <ChevronLeftIcon />
          </Button>
        </Hidden>
        {humanColor && (
          <ResourceCards
            playerState={gameState.player_state}
            playerKey={playerKey(gameState, humanColor)}
          />
        )}
      </div>
      <div className="actions-toolbar">
        {!(botsTurn || gameState.winning_color) && !replayMode && (
          <PlayButtons analysis={analysis} />
        )}
        {(botsTurn || gameState.winning_color) && (
          <Prompt gameState={gameState} isBotThinking={isBotThinking} />
        )}
      </div>
    </div>
  );
}

type OptionItem = {
  label: string;
  disabled: boolean;
  onClick: () => void;
};

type OptionsButtonProps = {
  menuListId: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  items: OptionItem[];
  disabled: boolean;
};

function OptionsButton({
  menuListId,
  icon,
  children,
  items,
  disabled,
}: OptionsButtonProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLAnchorElement>(null);

  const handleToggle = () => {
    setOpen((prevOpen) => !prevOpen);
  };
  const handleClose =
    (onClick?: () => void) => (event: MouseEvent | TouchEvent) => {
      if (
        anchorRef.current &&
        anchorRef.current.contains(event.target as Node)
      ) {
        return;
      }
      onClick?.();
      setOpen(false);
    };
  function handleListKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Tab") {
      event.preventDefault();
      setOpen(false);
    }
  }
  const prevOpen = useRef(open);
  useEffect(() => {
    if (prevOpen.current === true && open === false) {
      anchorRef.current && anchorRef.current.focus();
    }
    prevOpen.current = open;
  }, [open]);

  return (
    <React.Fragment>
      <Button
        disabled={disabled}
        ref={anchorRef}
        href="#"
        aria-controls={open ? menuListId : undefined}
        aria-haspopup="true"
        variant="contained"
        color="secondary"
        startIcon={icon}
        onClick={handleToggle}
      >
        {children}
      </Button>
      <Popper
        className="action-popover"
        open={open}
        anchorEl={anchorRef.current}
        role={undefined}
        transition
        disablePortal
      >
        {({ TransitionProps, placement }) => (
          <Grow
            {...TransitionProps}
            style={{
              transformOrigin:
                placement === "bottom" ? "center top" : "center bottom",
            }}
          >
            <Paper
              sx={{
                background: "#13202e",
                border: "1px solid rgba(224, 179, 84, 0.28)",
                boxShadow: "0 16px 40px rgba(0,0,0,0.55)",
              }}
            >
              <ClickAwayListener onClickAway={handleClose()}>
                <MenuList
                  autoFocusItem={open}
                  id={menuListId}
                  onKeyDown={handleListKeyDown}
                >
                  {items.map((item) => (
                    <MenuItem
                      key={item.label}
                      onClick={() => {
                        item.onClick();
                        setOpen(false);
                      }}
                      disabled={item.disabled}
                    >
                      {item.label}
                    </MenuItem>
                  ))}
                </MenuList>
              </ClickAwayListener>
            </Paper>
          </Grow>
        )}
      </Popper>
    </React.Fragment>
  );
}
