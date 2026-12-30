import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { ProblemError } from "@rustpost/jmap-client";
import { BRAND_SEED, HEX_COLOR, PRODUCT_NAME, PageHeader } from "@rustpost/ui";
import { useDeferredValue, useEffect, useId, useRef, useSyncExternalStore } from "react";
import { fieldErrors } from "../api/http.ts";
import { PROBLEM_MESSAGES, problemMessage } from "../api/problems.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { Surface } from "../components/Surface.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import {
  brandingOf,
  canSave,
  draftProblems,
  isDirty,
  outcomeUnknown,
  type Slot,
} from "./controller.ts";
import { useBrandingController } from "./BrandingHost.tsx";
import { ACCEPTED, ImageError } from "./image.ts";
import { BrandingPreviews } from "./Preview.tsx";

/** Starting points: any colour can be typed or picked. */
const PRESETS: { color: string; label: MessageDescriptor }[] = [
  { color: "#1a6bb8", label: msg`Blue` },
  { color: "#3949ab", label: msg`Indigo` },
  { color: "#7b4fa3", label: msg`Purple` },
  { color: "#ad1457", label: msg`Pink` },
  { color: "#b3261e", label: msg`Red` },
  { color: "#8d6e00", label: msg`Yellow` },
  { color: "#2e7d32", label: msg`Green` },
  { color: "#00796b", label: msg`Teal` },
];

function imageProblem(error: unknown): MessageDescriptor {
  const reason = error instanceof ImageError ? error.reason : null;
  if (reason === "type") return msg`Choose a PNG, SVG, JPEG or WebP image.`;
  if (reason === "size") return msg`This image is too large. Choose a smaller one.`;
  return msg`This image can't be read. Try another file, such as a PNG.`;
}

/** The first refused field says more than "some values aren't valid". */
function refusal(error: unknown): MessageDescriptor {
  const code = fieldErrors(error)[0]?.code;
  return (code && PROBLEM_MESSAGES[code]) || problemMessage(error);
}

function loadProblem(error: unknown): MessageDescriptor {
  // The branding always exists: a server without it is an older one.
  if (error instanceof ProblemError && error.status === 404) return msg`This server's version can't change the branding. Update the server first.`;
  return problemMessage(error);
}

function ColorField({
  label,
  value,
  fallback,
  invalid,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  /** What the picker opens at while nothing valid is typed. */
  fallback: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (color: string) => void;
}) {
  const { t } = useLingui();
  const c = useTheme().m3;
  return (
    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1.5 }}>
      <Box
        component="input"
        type="color"
        aria-label={t`${label}: color picker`}
        value={HEX_COLOR.test(value.trim()) ? value.trim().toLowerCase() : fallback}
        disabled={disabled}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
        sx={{ width: 56, height: 56, p: 0.5, flexShrink: 0, border: `1px solid ${c.outline}`, borderRadius: "8px", backgroundColor: "transparent", cursor: "pointer" }}
      />
      <TextField
        label={label}
        value={value}
        placeholder={fallback}
        disabled={disabled}
        error={invalid}
        helperText={invalid ? t`Enter a color such as #1a6bb8.` : undefined}
        onChange={(event) => onChange(event.target.value)}
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" }, inputLabel: { shrink: true } }}
        sx={{ width: 200 }}
      />
    </Box>
  );
}

function ImageField({
  title,
  help,
  dark = false,
  image,
  reading,
  error,
  disabled,
  onChoose,
  onRemove,
}: {
  title: string;
  help: string;
  dark?: boolean;
  image: { url: string } | null;
  reading: boolean;
  error: unknown;
  disabled: boolean;
  onChoose: (file: File) => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useLingui();
  const c = useTheme().m3;
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  return (
    <Box role="group" aria-labelledby={titleId} sx={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
      <Typography id={titleId} variant="subtitle2" component="h3">
        {title}
      </Typography>
      <Box
        sx={{
          height: 112,
          p: 2,
          display: "grid",
          placeItems: "center",
          borderRadius: "12px",
          border: `1px solid ${c.outlineVariant}`,
          backgroundColor: dark ? "#1b1b1f" : "#fff",
          color: dark ? "#c7c6ca" : "#46464f",
        }}
      >
        {reading ? (
          <CircularProgress size={24} aria-label={t`Reading the image…`} />
        ) : image ? (
          <Box component="img" src={image.url} alt={title} sx={{ maxWidth: "100%", maxHeight: 80, objectFit: "contain" }} />
        ) : (
          <Typography variant="body2">
            <Trans>No image</Trans>
          </Typography>
        )}
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
        {help}
      </Typography>
      {error ? (
        <Alert severity="error" role="alert">
          {i18n._(imageProblem(error))}
        </Alert>
      ) : null}
      <Box sx={{ display: "flex", gap: 1 }}>
        <Button variant="outlined" disabled={disabled} onClick={() => input.current?.click()} aria-describedby={titleId}>
          {image ? <Trans>Replace</Trans> : <Trans>Choose image</Trans>}
        </Button>
        {image && (
          <Button disabled={disabled} onClick={onRemove} aria-describedby={titleId}>
            <Trans>Remove</Trans>
          </Button>
        )}
      </Box>
      <input
        ref={input}
        type="file"
        accept={ACCEPTED}
        hidden
        aria-label={t`${title}: file`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Cleared, so that choosing the same file again counts as a choice.
          event.target.value = "";
          if (file) onChoose(file);
        }}
      />
    </Box>
  );
}

/**
 * The name, colours and logos of the webmail and this console (server
 * docs/branding.md). They are the server's, so only server admins get here.
 */
export function BrandingPage() {
  const { can } = useSession();
  if (!can.serverAdmin) return <NotFoundPage />;
  return <BrandingForm />;
}

function BrandingForm() {
  const { t, i18n } = useLingui();
  const c = useTheme().m3;
  const controller = useBrandingController();
  useEffect(() => controller.start(), [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { draft, stored, loadError, saveError } = state;
  // A colour picker reports every step: the previews may lag behind it.
  const preview = useDeferredValue(draft);
  const dirty = isDirty(state);

  // A 401 or 403 may mean that the session changed in another tab.
  const authLost = useAuthLost();
  useEffect(() => {
    for (const error of [loadError, saveError]) if (error instanceof ProblemError) authLost(error);
  }, [loadError, saveError, authLost]);

  const header = (
    <PageHeader title={t`Branding`} description={t`The name, colors and logos of the webmail and this console, for everyone on this server.`} />
  );
  const reload = (
    <Button color="inherit" size="small" onClick={() => void controller.reload()} disabled={state.loading || state.saving}>
      {stored ? <Trans>Load the current branding</Trans> : <Trans>Try again</Trans>}
    </Button>
  );

  if (!stored) {
    return (
      <>
        {header}
        {loadError ? (
          <Alert severity="error" role="alert" action={reload}>
            {i18n._(loadProblem(loadError))}
          </Alert>
        ) : (
          <Skeleton variant="rounded" height={320} aria-label={t`Loading the branding`} />
        )}
      </>
    );
  }

  const problems = draftProblems(draft);
  const locked = state.saving || state.loading;
  const image = (slot: Slot) => ({
    image: draft.images[slot],
    reading: state.reading[slot],
    error: state.imageErrors[slot],
    disabled: locked,
    onChoose: (file: File) => void controller.chooseImage(slot, file),
    onRemove: () => controller.removeImage(slot),
  });
  const primary = draft.primaryColor.trim().toLowerCase();

  return (
    <>
      {header}
      <Surface title={t`Name`} padded>
        <TextField
          label={t`Product name`}
          value={draft.name}
          placeholder={PRODUCT_NAME}
          disabled={locked}
          error={problems.name}
          helperText={problems.name ? t`Use at most 60 characters, without tabs or line breaks.` : t`In the browser tab, and next to the icon when there is no logo.`}
          onChange={(event) => controller.edit({ name: event.target.value })}
          slotProps={{ inputLabel: { shrink: true } }}
          fullWidth
          sx={{ maxWidth: 420 }}
        />
      </Surface>

      <Surface
        title={t`Colors`}
        description={t`The light and dark palettes are built from these colors. Their tones are adjusted so that text stays readable, so buttons may not match the color exactly.`}
        padded
      >
        <Box role="group" aria-label={t`Suggested colors`} sx={{ display: "flex", flexWrap: "wrap", gap: 1, mb: 3 }}>
          {[{ color: "", label: msg`RustPost orange` }, ...PRESETS].map(({ color, label }) => {
            const selected = primary === color;
            return (
              <Tooltip key={color} title={i18n._(label)}>
                <ButtonBase
                  aria-label={i18n._(label)}
                  aria-pressed={selected}
                  disabled={locked}
                  onClick={() => controller.edit({ primaryColor: color })}
                  sx={{
                    width: 40,
                    height: 40,
                    borderRadius: 999,
                    color: "#fff",
                    backgroundColor: color || BRAND_SEED,
                    outline: selected ? `2px solid ${c.onSurface}` : "none",
                    outlineOffset: 2,
                    "&.Mui-focusVisible": { outline: `3px solid ${c.primary}` },
                  }}
                >
                  {selected && <CheckIcon fontSize="small" />}
                </ButtonBase>
              </Tooltip>
            );
          })}
        </Box>
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          <ColorField
            label={t`Main color`}
            value={draft.primaryColor}
            fallback={BRAND_SEED}
            invalid={problems.primaryColor}
            disabled={locked}
            onChange={(primaryColor) => controller.edit({ primaryColor })}
          />
          <Box>
            <FormControlLabel
              control={
                <Switch
                  checked={draft.hasAccent}
                  disabled={locked}
                  onChange={(event) => controller.edit({ hasAccent: event.target.checked, accentColor: draft.accentColor || (brandingOf(draft).primaryColor ?? BRAND_SEED) })}
                />
              }
              label={t`Use another color for selected items`}
            />
            {draft.hasAccent && (
              <Box sx={{ mt: 1.5 }}>
                <ColorField
                  label={t`Accent color`}
                  value={draft.accentColor}
                  fallback={BRAND_SEED}
                  invalid={problems.accentColor}
                  disabled={locked}
                  onChange={(accentColor) => controller.edit({ accentColor })}
                />
              </Box>
            )}
          </Box>
        </Box>
      </Surface>

      <Surface title={t`Logos`} description={t`PNG, SVG, JPEG or WebP, best with a transparent background.`} padded>
        <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(3, minmax(0, 1fr))" } }}>
          <ImageField title={t`Logo`} help={t`On the sign-in page and in the top bar.`} {...image("logo")} />
          <ImageField title={t`Logo for the dark theme`} help={t`Without one, the logo shows on a white background.`} dark {...image("logoDark")} />
          <ImageField title={t`Icon`} help={t`Square. In the browser tab and on narrow screens.`} {...image("icon")} />
        </Box>
      </Surface>

      <Surface title={t`Preview`} padded>
        <BrandingPreviews branding={brandingOf(preview)} />
      </Surface>

      {loadError ? (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {i18n._(problemMessage(loadError))}
        </Alert>
      ) : null}
      {saveError ? (
        <Alert severity="error" role="alert" sx={{ mb: 2 }} action={state.mustReload ? reload : undefined}>
          {outcomeUnknown(saveError) ? (
            <Trans>
              The server didn't confirm the change, so it may or may not be saved. Load the current branding to see; that
              replaces what you have here.
            </Trans>
          ) : state.mustReload ? (
            <Trans>
              Someone else changed the branding since you opened this page. Nothing was saved. Load the current branding
              and make your changes again.
            </Trans>
          ) : (
            i18n._(refusal(saveError))
          )}
        </Alert>
      ) : null}
      {state.justSaved && (
        <Alert severity="success" role="status" sx={{ mb: 2 }}>
          <Trans>Saved. People see it the next time they load the webmail.</Trans>
        </Alert>
      )}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
        <Button
          variant="contained"
          disabled={!canSave(state)}
          onClick={() => void controller.save()}
          startIcon={state.saving ? <CircularProgress size={18} color="inherit" /> : null}
        >
          {state.saving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
        </Button>
        <Button disabled={!dirty || locked} onClick={controller.discard}>
          <Trans>Discard changes</Trans>
        </Button>
        <Box sx={{ flex: 1 }} />
        <Button disabled={locked} onClick={controller.useDefaults}>
          <Trans>Use RustPost's look</Trans>
        </Button>
      </Box>
    </>
  );
}
