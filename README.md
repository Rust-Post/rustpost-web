# RustMail Web

The webmail and admin panel for RustMail (the `rustmail-server` repository), built with React and
MUI. Both are static single-page apps: Node.js is only the build toolchain, and
the RustMail server serves the built files.

**Early development.** Only the internationalisation base exists so far: locale
selection, right-to-left detection, and a lint rule that rejects untranslated
text.

## Development

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run i18n:extract   # update the catalogs in locales/
```

Every user-visible string must go through a translation catalog; ESLint fails
the build otherwise.

## License

GNU Affero General Public License v3.0 or later. See [LICENSE](LICENSE).
