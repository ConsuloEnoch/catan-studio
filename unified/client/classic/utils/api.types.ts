export type Card = ResourceCard | DevelopmentCard | VictoryPointCard;
export type DevelopmentCard = "KNIGHT" | "MONOPOLY" | "YEAR_OF_PLENTY" | "ROAD_BUILDING";

export type Color = "RED" | "BLUE" | "ORANGE" | "WHITE";
export type TileCoordinate = [number, number, number];

export type GameActionRecord =
  // These are the special cases
  | [RollGameAction, [number, number]]
  | [DiscardGameAction, ResourceCard]
  | [[Color, "DISCARD_RESOURCE", null], null]
  | [MoveRobberAction, ResourceCard | null]
  | [BuyDevelopmentCardAction, DevelopmentCard | VictoryPointCard | null]
  // These are deterministic and carry no extra info
  | [BuildSettlementAction, null]
  | [BuildCityAction, null]
  | [BuildRoadAction, null]
  | [PlayKnightCardAction, null]
  | [PlayRoadBuildingAction, null]
  | [PlayMonopolyAction, null]
  | [PlayYearOfPlentyAction, null]
  | [MaritimeTradeAction, null]
  | [OfferTradeAction, null]
  | [AcceptTradeAction, null]
  | [RejectTradeAction, null]
  | [ConfirmTradeAction, null]
  | [CancelTradeAction, null]
  | [EndTurnAction, null];

export type RollGameAction = [Color, "ROLL", null];
export type DiscardGameAction = [Color, "DISCARD_RESOURCE", ResourceCard];
export type BuyDevelopmentCardAction = [Color, "BUY_DEVELOPMENT_CARD", null];
export type BuildSettlementAction = [Color, "BUILD_SETTLEMENT", number];
export type BuildCityAction = [Color, "BUILD_CITY", number];
export type BuildRoadAction = [Color, "BUILD_ROAD", [number, number]];
export type PlayKnightCardAction = [Color, "PLAY_KNIGHT_CARD", null];
export type PlayRoadBuildingAction = [Color, "PLAY_ROAD_BUILDING", null];
export type PlayMonopolyAction = [Color, "PLAY_MONOPOLY", ResourceCard];
export type PlayYearOfPlentyAction = [
  Color,
  "PLAY_YEAR_OF_PLENTY",
  [ResourceCard] | [ResourceCard, ResourceCard],
];
export type MoveRobberAction = [Color, "MOVE_ROBBER", [TileCoordinate, string?]];
export type MaritimeTradeAction = [Color, "MARITIME_TRADE", (ResourceCard | null)[]];
export type OfferTradeAction = [Color, "OFFER_TRADE", number[]];
export type AcceptTradeAction = [Color, "ACCEPT_TRADE", number[]];
export type RejectTradeAction = [Color, "REJECT_TRADE", number[]];
export type ConfirmTradeAction = [Color, "CONFIRM_TRADE", (number | Color)[]];
export type CancelTradeAction = [Color, "CANCEL_TRADE", null];
export type EndTurnAction = [Color, "END_TURN", null];

export type GameAction =
  | RollGameAction
  | DiscardGameAction
  | BuyDevelopmentCardAction
  | BuildSettlementAction
  | BuildCityAction
  | BuildRoadAction
  | PlayKnightCardAction
  | PlayRoadBuildingAction
  | PlayMonopolyAction
  | PlayYearOfPlentyAction
  | MoveRobberAction
  | MaritimeTradeAction
  | OfferTradeAction
  | AcceptTradeAction
  | RejectTradeAction
  | ConfirmTradeAction
  | CancelTradeAction
  | EndTurnAction;

export interface PlayerState {
  [key: string]: number | boolean | undefined;
}
export type VictoryPointCard = "VICTORY_POINT";
export type ResourceCard = "WOOD" | "BRICK" | "SHEEP" | "WHEAT" | "ORE";
export type Building = "SETTLEMENT" | "CITY";

type ResourceTile = {
  id: number;
  type: "RESOURCE_TILE";
  resource: ResourceCard;
  number: number;
};

type DesertTile = {
  id: number;
  type: "DESERT";
};

type WaterTile = {
  type: "WATER";
};

type PortTile = {
  id: number;
  type: "PORT";
  direction: Direction;
  resource: ResourceCard | null;
};

export type Tile = ResourceTile | DesertTile | WaterTile | PortTile;

export type PlacedTile = {
  coordinate: TileCoordinate;
  tile: Tile;
};

export type GameNode = {
  id: number;
  tile_coordinate: TileCoordinate;
  direction: Direction;
  building: Building | null;
  color: Color | null;
};

export type GameEdge = {
  id: [number, number];
  color: Color | null;
  direction: Direction;
  tile_coordinate: TileCoordinate;
};

/**
 * The single payload GET /api/games/.../states/... returns: the game's state
 * document, plus the few things a browser needs that are not state — the
 * legal actions, which seats are bots, and the board geometry.
 * Built by catanatron.serialization.web_view.
 */
export type MoveRequest = GameAction | { bank_trades: MaritimeTradeAction[] } | { timeout: true };
export type GameState = {
  clock?: import("@table/Clock").Timer | null;
  exchange?: { rates: number[]; stock: number[]; offers: number };
  bot_error?: string;
  viewer_color?: Color;
  player_names?: Partial<Record<Color, string>>;
  final_scores?: Partial<Record<Color, number>>;
  is_road_building?: boolean;
  free_roads_available?: number;
  version?: string | null;
  version_available?: boolean;
  gnn_supported?: boolean;
  tiles: PlacedTile[];
  adjacent_tiles: Record<string, Tile[]>;
  bot_colors: Color[];
  colors: Color[];
  current_color: Color;
  winning_color: Color | null;
  current_prompt: string;
  current_trade?: number[];
  acceptees?: boolean[];
  player_state: PlayerState;
  action_records: GameActionRecord[];
  robber_coordinate: TileCoordinate;
  current_discard_count: number;
  nodes: Record<string, GameNode>;
  edges: GameEdge[];
  current_playable_actions: GameAction[];
  is_initial_build_phase: boolean;
  longest_roads_by_player: Partial<Record<Color, number>>;
  edgeActions?: GameAction[];
  nodeActions?: GameAction[];
  state_index: number;

  // Also present, from the state document itself.
  schema_version: number;
  game: {
    id: string;
    vps_to_win: number;
    discard_limit: number;
    friendly_robber: boolean;
  };
  num_turns: number;
  current_player_index: number;
  current_turn_index: number;
  resource_freqdeck: number[];
  development_listdeck: Record<string, number>;
};

export type AnalysisReason = {
  label: string;
  delta: number;
};

export type CoachStrategy = "stable" | "gnn";

export type CoachInfo = {
  gnn_available: boolean;
  version: string;
  notice: string | null;
};

export type CoachContext = {
  strategy?: CoachStrategy;
  version?: string;
  private_turn?: boolean;
};

export type DiscardOption = {
  discard: ResourceCard[];
  keep: ResourceCard[];
  affords: ("city" | "settlement" | "development" | "road")[];
  win_probability: number | null;
};

export type DiscardPlan = {
  state_index: number;
  required: number;
  combinations: number;
  options: DiscardOption[];
};

export type DevelopmentEstimate = {
  color: Color;
  count: number;
  at_least_one: Record<DevelopmentCard | VictoryPointCard, number>;
};

type CoachAdvice = {
  discard_plan?: DiscardPlan | null;
  development_estimates?: DevelopmentEstimate[];
};

export type RankedAnalysisAction = {
  action: string;
  winning_line?: string[];
  win_probability: number;
  loss: number;
  reasons: AnalysisReason[];
};

export type LiveAnalysis = CoachContext &
  CoachAdvice & {
    seat: Color;
    model: string;
    fallback: boolean;
    notice: string | null;
    forced: boolean;
    actions: RankedAnalysisAction[];
  };

export type PositionLine = {
  action: string;
  winning_line?: string[];
  summary: string;
  win_probability: number;
  loss: number;
  reasons: AnalysisReason[];
};

export type PositionLines = CoachContext &
  CoachAdvice & {
    seat: Color;
    model: string;
    fallback: boolean;
    notice: string | null;
    forced: boolean;
    ordering: "tiles" | "win_probability";
    win_probability: number | null;
    played: string | null;
    lines: PositionLine[];
  };

export type SearchLine = {
  action: string;
  winning_line?: string[];
  summary?: string;
  win_probability: number;
  loss: number;
  visits: number;
  reasons: AnalysisReason[];
};

export type SearchSnapshot = CoachContext & {
  job_id: string;
  running: boolean;
  state_index: number;
  source: "immediate" | "search";
  seat: Color;
  model: string;
  fallback: boolean;
  notice: string | null;
  forced: boolean;
  simulations: number;
  nodes: number;
  elapsed: number;
  horizon: number;
  uncertainty: number;
  lines: SearchLine[];
};

export type DecisionGrade = "best" | "near-tie" | "mistake" | "blunder";

export type ReviewedDecision = {
  ply: number;
  seat: Color;
  played: string;
  best: string;
  winning_line?: string[];
  win_probability: number;
  loss: number;
  reasons: AnalysisReason[];
  grade: DecisionGrade;
};

export type ReportInfo = {
  report_id: string;
  status: "running" | "paused" | "failed" | "complete";
  version: string;
  version_available: boolean;
  through_index: number;
  head_index: number;
  decision_count: number;
  simulations: number;
  error: string | null;
};

export type ReviewIndex = {
  reports: ReportInfo[];
  gnn_available: boolean;
  version: string;
  bound_version: string | null;
  version_available: boolean;
};

export type BlunderReport = {
  seat: Color | null;
  model: string;
  fallback: boolean;
  notice: string | null;
  search_budget: "immediate" | "simulations";
  version?: string;
  complete: boolean;
  through_index: number;
  head_index: number;
  decisions: ReviewedDecision[];
};

export type SeatWinProbability = {
  color: Color;
  win_probability: number;
  delta: number;
  reasons: AnalysisReason[];
};

export type OpeningNodeScore = {
  node_id: number;
  action: string;
  summary: string;
  win_probability: number;
  loss: number;
  pips: number;
  resources: ResourceCard[];
  port: string | null;
  rank: number;
};

export type WinProbabilitiesResponse = {
  state_index: number;
  model: string;
  fallback: boolean;
  notice: string | null;
  win_probabilities: Partial<Record<Color, number>>;
  deltas: Partial<Record<Color, number>>;
  seats: SeatWinProbability[];
  is_opening_settlement: boolean;
  opening_nodes: OpeningNodeScore[];
};

export type TimelinePoint = {
  ply: number;
  turn: number;
  actor: Color | null;
  action_type: string | null;
  detail: string | null;
  dice_total: number | null;
  played: string | null;
  win_probs: Partial<Record<Color, number>>;
  luck_delta: Partial<Record<Color, number>>;
};

export type SeatLuckSummary = {
  net_luck: number;
  biggest_gain: number;
  biggest_gain_ply: number | null;
  biggest_drop: number;
  biggest_drop_ply: number | null;
};

export type GameTimelineResponse = {
  game_id: string;
  model: string;
  fallback: boolean;
  notice: string | null;
  colors: Color[];
  human_color: Color | null;
  head_index: number;
  points: TimelinePoint[];
  luck_summary: Partial<Record<Color, SeatLuckSummary>>;
  dice_histogram: Record<string, number>;
};
const DIRECTIONS = [
  "NORTH",
  "NORTHEAST",
  "SOUTHEAST",
  "SOUTH",
  "SOUTHWEST",
  "NORTHWEST",
  "EAST",
  "WEST",
] as const;

export type Direction = (typeof DIRECTIONS)[number];
