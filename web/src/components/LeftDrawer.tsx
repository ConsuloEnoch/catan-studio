import React, { useCallback, useContext } from "react";
import cn from "classnames";
import SwipeableDrawer from "@mui/material/SwipeableDrawer";
import Drawer from "@mui/material/Drawer";

import Hidden from "./Hidden";
import PlayerStateBox from "./PlayerStateBox";
import PlayModeToggle from "./PlayModeToggle";
import TimingSettings from "./TimingSettings";
import { actionRecordText, botMeta, colorName, useLocale } from "../i18n";
import type { Room } from "../utils/rooms";
import { store } from "../store";
import ACTIONS from "../actions";
import { getHumanColor, playerKey } from "../utils/stateUtils";
import {
  type GameState,
  type WinProbabilitiesResponse,
} from "../utils/api.types";
import { type PlayMode } from "../utils/playMode";
import { isTabOrShift, type InteractionEvent } from "../utils/events";

import "./LeftDrawer.scss";

type SeatOdds = Pick<WinProbabilitiesResponse, "win_probabilities"> &
  Partial<Pick<WinProbabilitiesResponse, "deltas">>;

function DrawerContent({
  gameState,
  bots,
  winData,
  hideWinRate = false,
  playMode,
  onPlayModeChange,
  presentationDelay,
  onPresentationDelay,
}: {
  gameState: GameState;
  bots?: Room["bots"];
  winData?: SeatOdds | null;
  hideWinRate?: boolean;
  playMode?: PlayMode;
  onPlayModeChange?: (mode: PlayMode) => void;
  presentationDelay?: number;
  onPresentationDelay?: (milliseconds: number) => void;
}) {
  const { locale, isZh } = useLocale();
  const humanColor = getHumanColor(gameState);

  return (
    <div className="left-drawer-inner">
      {(playMode || presentationDelay !== undefined) && (
        <div className="drawer-controls">
          {playMode && onPlayModeChange && (
            <PlayModeToggle mode={playMode} onChange={onPlayModeChange} />
          )}
          {presentationDelay !== undefined && onPresentationDelay && (
            <TimingSettings
              presentationDelay={presentationDelay}
              onPresentationDelay={onPresentationDelay}
            />
          )}
        </div>
      )}

      <div className="drawer-section-label">{isZh ? "玩家状态" : "Seats"}</div>
      <div className="players-stack">
        {gameState.colors.map((color) => {
          const key = playerKey(gameState, color);
          const bot = bots?.[color];
          const name = bot
            ? [
                colorName(color, locale),
                botMeta(bot.key, "AI", locale).tier,
                bot.params.gnn ? "GNN-S" : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : gameState.player_names?.[color];
          return (
            <React.Fragment key={color}>
              <PlayerStateBox
                playerState={gameState.player_state}
                playerKey={key}
                color={color}
                name={name}
                finalScore={gameState.final_scores?.[color]}
                isCurrent={
                  !gameState.winning_color && gameState.current_color === color
                }
                isHuman={humanColor === color}
                winProbability={winData?.win_probabilities[color]}
                winDelta={winData?.deltas?.[color]}
                hideWinRate={hideWinRate}
              />
            </React.Fragment>
          );
        })}
      </div>

      <div className="drawer-section-label">
        {isZh ? "行动日志" : "Action Log"}
      </div>
      <div className="log">
        {gameState.action_records.length === 0 ? (
          <div className="log-empty">
            {isZh ? "等待第一步操作…" : "Waiting for the first move…"}
          </div>
        ) : (
          gameState.action_records
            .slice()
            .reverse()
            .map((actionRecord, i) => (
              <div
                key={i}
                className={cn(
                  "log-row",
                  `seat-${actionRecord[0][0].toLowerCase()}`,
                )}
              >
                {actionRecordText(gameState, actionRecord, locale)}
              </div>
            ))
        )}
      </div>
    </div>
  );
}

export default function LeftDrawer({
  bots,
  winData,
  hideWinRate = false,
  playMode,
  onPlayModeChange,
  presentationDelay,
  onPresentationDelay,
}: {
  bots?: Room["bots"];
  winData?: SeatOdds | null;
  hideWinRate?: boolean;
  playMode?: PlayMode;
  onPlayModeChange?: (mode: PlayMode) => void;
  presentationDelay?: number;
  onPresentationDelay?: (milliseconds: number) => void;
} = {}) {
  const { state, dispatch } = useContext(store);
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

  const openLeftDrawer = useCallback(
    (event: InteractionEvent) => {
      if (isTabOrShift(event)) return;
      dispatch({ type: ACTIONS.SET_LEFT_DRAWER_OPENED, data: true });
    },
    [dispatch],
  );
  const closeLeftDrawer = useCallback(
    (event: InteractionEvent) => {
      if (isTabOrShift(event)) return;
      dispatch({ type: ACTIONS.SET_LEFT_DRAWER_OPENED, data: false });
    },
    [dispatch],
  );

  if (!state.gameState) return null;

  return (
    <>
      <Hidden breakpoint={{ size: "md", direction: "up" }} implementation="js">
        <SwipeableDrawer
          className="left-drawer"
          anchor="left"
          open={state.isLeftDrawerOpen}
          onClose={closeLeftDrawer}
          onOpen={openLeftDrawer}
          disableBackdropTransition={!iOS}
          disableDiscovery={iOS}
          ModalProps={{ keepMounted: false }}
          onKeyDown={closeLeftDrawer}
        >
          <DrawerContent
            gameState={state.gameState}
            bots={bots}
            winData={winData}
            hideWinRate={hideWinRate}
            playMode={playMode}
            onPlayModeChange={onPlayModeChange}
            presentationDelay={presentationDelay}
            onPresentationDelay={onPresentationDelay}
          />
        </SwipeableDrawer>
      </Hidden>
      <Hidden
        breakpoint={{ size: "md", direction: "down" }}
        implementation="js"
      >
        <Drawer className="left-drawer" anchor="left" variant="permanent" open>
          <DrawerContent
            gameState={state.gameState}
            bots={bots}
            winData={winData}
            hideWinRate={hideWinRate}
            playMode={playMode}
            onPlayModeChange={onPlayModeChange}
            presentationDelay={presentationDelay}
            onPresentationDelay={onPresentationDelay}
          />
        </Drawer>
      </Hidden>
    </>
  );
}
