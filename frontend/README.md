# School Management and Security System frontend

React 18, Vite, Tailwind CSS, and the Better Auth React client power the operator interface.

## Development

```powershell
npm install
npm run dev
```

The dev server runs on http://localhost:3100. Vite proxies every `/api/*` request to the backend API on port 8100. `/api/auth`, `/api/management` and `/api/public` keep their path; the backend forwards them to the private auth service (127.0.0.1:3105). `/api/timetable/*` and all other `/api/*` paths have the `/api` prefix removed; the backend forwards `/timetable/*` to the timetable service (127.0.0.1:8120). Set `VITE_AUTH_URL` or `VITE_API_URL` only when those services are hosted on different public origins.

See `../RUNNING.md` for starting the backend and `../docs/modules/frontend.md` for the module guide.

## Image handling

Enrollment and recognition images are decoded and rewritten locally, resized to at most 1280 pixels on the longest edge, JPEG-compressed below 2.8 MB, and then base64-encoded. The backend decodes the transient JSON payload in memory. Do not add raw image persistence without a separate retention, authorization, encryption, deletion, and legal review.

## Accessibility contract

The product targets WCAG 2.2 AA. Preserve semantic controls, the skip link, visible focus, 44px primary targets, responsive reflow, reduced-motion support, field-linked errors, and complete dialog focus behavior. Validate with automated and manual keyboard/screen-reader testing.

## Test and build

```powershell
npm test
npm run build
```
