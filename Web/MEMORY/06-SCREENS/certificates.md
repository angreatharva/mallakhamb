# Certificates screens

Server side and rules: `Server/MEMORY/modules/certificates.md`; spec
`docs/participation-certificates-plan.md`. Built 2026-11-29.

| Screen | Route / place | File |
|---|---|---|
| Public certificates | `/certificates?c=<code>&team=&gender=&age=&app=&q=` (navbar hidden, like `/scores`) | `pages/public/PublicCertificates.jsx` |
| Coach certificates | `/coach/certificates` (nav "Team / Certificates" in the coach AppHeader) | `pages/coach/CoachCertificates.jsx` |
| Admin / Super Admin tab | dashboard tab `certificates` (Certificates · Email coaches · Settings & QR · Templates[SA]) | `components/certificates/CertificatesAdmin.jsx` |
| Template library + editor | Super Admin → Certificates → Templates | `TemplateLibrary.jsx`, `TemplateEditor.jsx`, `PdfPage.jsx` |
| Email coaches desk | tab inside CertificatesAdmin | `CertificateEmailDesk.jsx` (+ `QuotaCard`) |
| Competition dialog section | SuperAdminManagement → Edit competition | `CompetitionCertificateSection.jsx` |

- `CertificateList.jsx` is shared by all three lists (filters from the server's
  `filters` block; the team filter hides itself when there is only one team).
- Public downloads are plain `<a href>` to the API (`publicCertificatesAPI.viewUrl /
  downloadUrl / zipUrl`) — phones handle the PDF. Signed-in downloads are blobs via axios
  (`openBlob`, `saveBlob`, `fileNameOf` reads `Content-Disposition`, exposed by CORS).
- `pdfjs-dist@4` is dynamic-imported in `PdfPage.loadPdfjs()` only (editor + sample
  preview); its worker comes via `?url`. CSP `worker-src 'self' blob:` allows it.
- The QR on Settings & QR is a `data:` URL (CSP `img-src` has no `blob:`).
- Print ink default `DEFAULT_INK` lives in `certificateInk.js`, exempt from the
  colour lint (it is PDF data, not a screen colour).
- Tests: `components/certificates/certificates.test.jsx`.
