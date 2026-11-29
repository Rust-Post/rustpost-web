# Crypto test fixtures

Committed once; the tests read them as they are.

- `rfc9788/` — test vectors from RFC 9788 Appendix C (C.1.3, C.2.1, C.2.2,
  C.2.5, C.3.1 and the decrypted form C.3.1.2), cut from the RFC text with
  CRLF line ends. The RFC text drops trailing whitespace, so the `-- `
  signature separator lost its space; it was put back (OpenSSL then verifies
  the signatures).
- `rfc9216/` — the S/MIME example keys of RFC 9216: the RSA CA, Alice's and
  Bob's certificates and keys, and Bob's PKCS #12 (legacy 3DES, password
  `bob`).
- `openssl/` — made with OpenSSL 3.6.3 from the RFC 9216 keys: PKCS #12
  exports (OpenSSL 3 defaults, AES with a SHA-256 MAC as Windows writes it,
  and `-legacy` RC2), raw and PKCS #1 v1.5 RSA vectors (`pkeyutl`), and
  `cms` messages (AES-256-CBC enveloped, AES-256-GCM auth-enveloped,
  detached and opaque signed). Passphrase `openssl-fixture`.
- `openpgp/` — `ana.*` was generated with OpenPGP.js 6.3.3 (passphrase
  `ana fixture passphrase`); `gnupg-*` with GnuPG 2.5.24: Bo's Ed25519 key
  and Cy's RSA 3072 key (passphrase `gnupg-fixture-passphrase`), a PGP/MIME
  signed message as Mutt builds it, a signed and encrypted one to Ana, and
  inline (cleartext signed, armored encrypted) messages.
- `build/` — the builder's output for each structure of docs/crypto.md 4.4
  with fixed random bytes; `UPDATE_FIXTURES=1 npx vitest run src/crypto/mime`
  rewrites them, and the diff must then be reviewed by hand.
