import { Trans, useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { SHORTCUT_KEYS } from "../mail/shortcuts.ts";

type Row = [keys: string[], description: string];

function Group({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <Box component="section" sx={{ breakInside: "avoid", mb: 2.5 }}>
      <Typography variant="subtitle2" component="h3" color="text.secondary" sx={{ mb: 1 }}>
        {title}
      </Typography>
      <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 2.5, rowGap: 1, alignItems: "center" }}>
        {rows.map(([keys, description]) => (
          <Box key={description} sx={{ display: "contents" }}>
            <Box component="dt" sx={{ display: "flex", gap: 0.5, flexWrap: "wrap" }} dir="ltr">
              {keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </Box>
            <Typography component="dd" sx={{ m: 0, fontSize: 14 }}>
              {description}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("sm"));
  const keys = SHORTCUT_KEYS;
  const navigate: Row[] = [
    [[keys.next], t`Next message`],
    [[keys.previous], t`Previous message`],
    [["↑", "↓"], t`Move in the message list`],
    [[keys.extendUp, keys.extendDown], t`Extend the selection`],
    [[t`Enter`], t`Open the selected message`],
    [[t`Esc`], t`Close the message, clear the selection or the search`],
    [[keys.search], t`Search`],
    [[keys.help], t`Show keyboard shortcuts`],
  ];
  const select: Row[] = [
    [[keys.toggleSelect, t`Space`], t`Select or unselect the message`],
    [[keys.selectAll], t`Select all messages in this view`],
    [[keys.contextMenu], t`Open the actions menu`],
  ];
  const organize: Row[] = [
    [[keys.delete, keys.deleteAlt], t`Delete`],
    [[keys.archive], t`Archive`],
    [[keys.move], t`Move to a folder`],
    [[keys.junk], t`Mark as junk, or not junk in Junk`],
    [[keys.toggleRead], t`Mark as read or unread`],
    [[keys.markRead], t`Mark as read`],
    [[keys.markUnread], t`Mark as unread`],
    [[keys.toggleFlag], t`Flag or unflag`],
  ];
  const write: Row[] = [
    [[keys.compose], t`New message`],
    [[keys.reply], t`Reply`],
    [[keys.replyAll], t`Reply all`],
    [[keys.forward], t`Forward`],
    [[keys.send], t`Send (in a message)`],
    [[keys.save], t`Save the draft`],
    [[keys.link], t`Insert a link`],
  ];
  const folders: Row[] = [
    [["→", "←"], t`Expand or collapse a folder`],
    [[keys.rename], t`Rename the folder`],
    [[t`Del`], t`Delete the folder`],
  ];
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="shortcuts-title" maxWidth="md" fullWidth fullScreen={narrow}>
      <DialogTitle id="shortcuts-title">
        <Trans>Keyboard shortcuts</Trans>
      </DialogTitle>
      <DialogContent sx={{ columnCount: { xs: 1, md: 2 }, columnGap: 5 }}>
        <Group title={t`Navigate`} rows={navigate} />
        <Group title={t`Select`} rows={select} />
        <Group title={t`Organize`} rows={organize} />
        <Group title={t`Write`} rows={write} />
        <Group title={t`Folders`} rows={folders} />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Close`}</Button>
      </DialogActions>
    </Dialog>
  );
}
