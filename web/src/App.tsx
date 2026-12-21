import type { PropsWithChildren } from "react";
import { BrowserRouter as Router, Routes, Route, useLocation } from "react-router-dom";
import { SnackbarProvider } from "notistack";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import Fade from "@mui/material/Fade";

import { LocaleProvider } from "./i18n";
import GameScreen from "./pages/GameScreen";
import HomePage from "./pages/HomePage";
import RoomsPage from "./pages/RoomsPage";
import ReplayScreen from "./pages/ReplayScreen";
import { StateProvider } from "./store";

import "./App.scss";

const theme = createTheme({
  breakpoints: {
    values: { xs: 0, sm: 600, md: 960, lg: 1280, xl: 1920 },
  },
  palette: {
    mode: "dark",
    primary: {
      main: "#e0b354",
      light: "#f0ca72",
      dark: "#b88c30",
      contrastText: "#1a1306",
    },
    secondary: {
      main: "#2a4158",
      light: "#3b5875",
      dark: "#1a2b3c",
      contrastText: "#f4f1ea",
    },
    success: {
      main: "#35c984",
    },
    warning: {
      main: "#f2a93b",
    },
    error: {
      main: "#ef6461",
    },
    background: {
      default: "#0a1118",
      paper: "#13202e",
    },
    text: {
      primary: "#f4f1ea",
      secondary: "#a8b5c2",
    },
    divider: "rgba(255, 255, 255, 0.09)",
  },
  typography: {
    fontFamily:
      '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    button: {
      textTransform: "none",
      fontWeight: 600,
      letterSpacing: "0.01em",
    },
  },
  shape: {
    borderRadius: 10,
  },
  components: {
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: "none",
        },
      },
    },
    MuiDialog: {
      styleOverrides: {
        paper: {
          backgroundColor: "#121e2b",
          border: "1px solid rgba(224, 179, 84, 0.25)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.6)",
          borderRadius: 18,
        },
      },
    },
    MuiMenu: {
      styleOverrides: {
        paper: {
          backgroundColor: "#142231",
          border: "1px solid rgba(255, 255, 255, 0.12)",
        },
      },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          backgroundColor: "#0e1822",
          border: "1px solid rgba(224, 179, 84, 0.28)",
          color: "#f4f1ea",
          fontSize: "0.76rem",
          padding: "8px 10px",
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: 10,
        },
      },
    },
  },
});

function GameSession({ children }: PropsWithChildren) {
  const { pathname } = useLocation();
  // Late action responses must never dispatch into a replay or a different game.
  return <StateProvider key={pathname}>{children}</StateProvider>;
}

function App() {
  return (
    <LocaleProvider>
      <ThemeProvider theme={theme}>
        <Router>
          <SnackbarProvider
            classes={{ containerRoot: "snackbar-container" }}
            maxSnack={1}
            autoHideDuration={1500}
            TransitionComponent={Fade}
            TransitionProps={{ timeout: 120 }}
          >
            <GameSession>
              <Routes>
                <Route path="/rooms/:gameId?" element={<RoomsPage />} />
                <Route
                  path="/games/:gameId/states/:stateIndex"
                  element={<GameScreen replayMode={true} />}
                />
                <Route path="/replays/:gameId" element={<ReplayScreen />} />
                <Route
                  path="/games/:gameId"
                  element={<GameScreen replayMode={false} />}
                />
                <Route path="/" element={<HomePage />} />
              </Routes>
            </GameSession>
          </SnackbarProvider>
        </Router>
      </ThemeProvider>
    </LocaleProvider>
  );
}

export default App;
