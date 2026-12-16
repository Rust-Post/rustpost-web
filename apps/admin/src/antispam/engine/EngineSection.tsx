import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Paper from "@mui/material/Paper";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useEffect, useRef, type ReactNode } from "react";
import { MONO_STACK } from "@rustpost/ui";
import { Surface } from "../../components/Surface.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { useEngine } from "./EngineContext.tsx";
import { canSave, isDirty } from "./settingsController.ts";
import { engineFieldMessage, engineProblem } from "./text.ts";

/** Field paths as the administrator reads them in a list. */
function Paths({ paths }: { paths: readonly string[] }) {
  return (
    <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
      {paths.map((path) => (
        <li key={path}>
          <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13 }}>
            {path}
          </Box>
        </li>
      ))}
    </Box>
  );
}

/** Saves the whole settings document; shows conflicts and errors that are not at a field. */
export function SaveBar() {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const c = useTheme().m3;
  const { controller, state } = useEngine();
  const saved = useRef(state.saved);
  useEffect(() => {
    if (state.saved > saved.current) toast(t`Content filter settings saved. They apply on this server now and on the others within a minute.`);
    saved.current = state.saved;
  }, [state.saved, toast, t]);
  const dirty = isDirty(state);
  const count = Object.keys(state.edits).length + Object.keys(state.invalid).length;
  const fieldErrors = Object.entries(state.fieldErrors);
  if (!state.base || (!dirty && !state.conflict && !state.overlap && !state.saveError && !state.loadError)) return null;

  return (
    <Paper
      elevation={0}
      role="region"
      aria-label={t`Unsaved content filter settings`}
      sx={{
        position: "sticky",
        bottom: 12,
        zIndex: 5,
        mt: 2,
        p: 2,
        borderRadius: "16px",
        border: `1px solid ${c.outlineVariant}`,
        backgroundColor: c.surfaceContainerHigh,
      }}
    >
      {state.loadError ? (
        <Alert
          severity="error"
          role="alert"
          sx={{ mb: 1.5 }}
          action={
            <Button color="inherit" size="small" onClick={() => void controller.load()} disabled={state.busy !== null}>
              <Trans>Try again</Trans>
            </Button>
          }
        >
          <Trans>The settings could not be loaded again:</Trans> {i18n._(engineProblem(state.loadError))}
        </Alert>
      ) : null}
      {state.conflict && (
        <Alert
          severity="warning"
          role="alert"
          sx={{ mb: 1.5 }}
          action={
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <Button color="inherit" size="small" onClick={() => void controller.load()} disabled={state.busy !== null}>
                <Trans>Reload and keep my changes</Trans>
              </Button>
            </Box>
          }
        >
          <AlertTitle>
            <Trans>Someone else saved these settings meanwhile</Trans>
          </AlertTitle>
          <Trans>
            Nothing of yours was saved, and nothing of theirs was overwritten. Reload to see their settings with your changes on top, check them, and
            save again.
          </Trans>
        </Alert>
      )}
      {state.overlap && state.overlap.length > 0 && (
        <Alert severity="info" role="status" sx={{ mb: 1.5 }}>
          <Trans>You and the other administrator both changed these settings. Yours are shown; check them before saving:</Trans>
          <Paths paths={state.overlap} />
        </Alert>
      )}
      {fieldErrors.length > 0 && (
        <Alert severity="error" role="alert" sx={{ mb: 1.5 }}>
          <Trans>The server refused some values. They are marked at their fields:</Trans>
          <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
            {fieldErrors.map(([path, code]) => (
              <li key={path}>
                <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13 }}>
                  {path}
                </Box>
                {": "}
                {i18n._(engineFieldMessage(code))}
              </li>
            ))}
          </Box>
        </Alert>
      )}
      {state.saveError ? (
        <Alert severity="error" role="alert" sx={{ mb: 1.5 }}>
          {i18n._(engineProblem(state.saveError))}
        </Alert>
      ) : null}
      {Object.keys(state.invalid).length > 0 && (
        <Typography variant="body2" color="error" sx={{ mb: 1 }}>
          <Trans>Some fields don't hold a number yet. Fix them to save.</Trans>
        </Typography>
      )}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Typography variant="body2" sx={{ flex: "1 1 200px" }}>
          {dirty ? plural(count, { one: "# unsaved change in the content filter", other: "# unsaved changes in the content filter" }) : null}
        </Typography>
        <Button onClick={() => controller.discard()} disabled={!dirty || state.busy === "save"}>
          <Trans>Discard changes</Trans>
        </Button>
        <Button
          variant="contained"
          onClick={() => void controller.save()}
          disabled={!canSave(state)}
          startIcon={state.busy === "save" ? <CircularProgress size={16} color="inherit" /> : null}
        >
          <Trans>Save changes</Trans>
        </Button>
      </Box>
    </Paper>
  );
}

/** A section of the content filter's settings: loading, errors, the form and the save bar. */
export function EngineSection({ children }: { children: ReactNode }) {
  const { i18n } = useLingui();
  const { controller, state } = useEngine();
  if (state.unavailable) {
    return (
      <Alert severity="info" role="status">
        <Trans>
          This server runs without the content filter, so there is nothing to set here. It is on unless the [antispam] section of the server's
          configuration file says content_filter = false.
        </Trans>
      </Alert>
    );
  }
  if (!state.base) {
    if (state.loadError) {
      return (
        <Alert
          severity="error"
          role="alert"
          action={
            <Button color="inherit" size="small" onClick={() => void controller.load()}>
              <Trans>Try again</Trans>
            </Button>
          }
        >
          {i18n._(engineProblem(state.loadError))}
        </Alert>
      );
    }
    return (
      <Surface padded>
        <Skeleton height={44} />
        <Skeleton height={44} />
        <Skeleton height={44} />
      </Surface>
    );
  }
  return (
    <>
      {state.base.source === "default" && (
        <Alert severity="info" variant="outlined" role="note" sx={{ mb: 3 }}>
          <Trans>
            The content filter runs with its built-in defaults. The first save stores the settings in the database, for every server of the cluster.
          </Trans>
        </Alert>
      )}
      {children}
      <SaveBar />
    </>
  );
}
