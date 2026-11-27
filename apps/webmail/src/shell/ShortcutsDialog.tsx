import { Trans, useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import { SHORTCUT_KEYS } from "../mail/shortcuts.ts";

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const keys = SHORTCUT_KEYS;
  const shortcuts: [string[], string][] = [
    [[keys.next], t`Next message`],
    [[keys.previous], t`Previous message`],
    [["↑", "↓"], t`Move in the message list`],
    [[t`Enter`], t`Open the selected message`],
    [[keys.toggleRead], t`Mark as read or unread`],
    [[keys.toggleFlag], t`Flag or unflag`],
    [[keys.search], t`Search`],
    [[t`Esc`], t`Close the message or clear the search`],
    [[keys.help], t`Show keyboard shortcuts`],
  ];
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="shortcuts-title" maxWidth="xs" fullWidth>
      <DialogTitle id="shortcuts-title">
        <Trans>Keyboard shortcuts</Trans>
      </DialogTitle>
      <DialogContent>
        <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 3, rowGap: 1.25, alignItems: "center" }}>
          {shortcuts.map(([keys, description]) => (
            <Box key={description} sx={{ display: "contents" }}>
              <Box component="dt" sx={{ display: "flex", gap: 0.5 }} dir="ltr">
                {keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </Box>
              <Typography component="dd" sx={{ m: 0 }}>
                {description}
              </Typography>
            </Box>
          ))}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Close`}</Button>
      </DialogActions>
    </Dialog>
  );
}
