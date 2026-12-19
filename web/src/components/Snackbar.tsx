import { IconButton } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";

import { actionRecordText, type Locale } from "../i18n";
import type { GameState } from "../utils/api.types";

type SnackbarKey = string | number;

export const snackbarActions =
  (closeSnackbar: (key?: SnackbarKey) => void) => (key: string) => (
    <IconButton
      size="small"
      aria-label="close"
      color="inherit"
      onClick={() => closeSnackbar(key)}
    >
      <CloseIcon fontSize="small" />
    </IconButton>
  );

export function dispatchSnackbar(
  enqueueSnackbar: (
    message: string,
    options: { action: (key: string) => React.ReactNode; onClick: () => void },
  ) => SnackbarKey,
  closeSnackbar: (key?: string | number) => void,
  gameState: GameState,
  locale: Locale = "zh",
) {
  const latest = gameState.action_records.slice(-1)[0];
  if (!latest) return;
  enqueueSnackbar(actionRecordText(gameState, latest, locale), {
    action: snackbarActions(closeSnackbar),
    onClick: () => {
      closeSnackbar();
    },
  });
}
