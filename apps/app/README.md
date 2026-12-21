This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
# Operator sessions

Write access requires a strong `UPLOAD_SECRET`, shared by all app instances. It signs the operator's HTTP-only session cookie. `UPLOAD_KEY_TTL` sets the session lifetime in seconds (default 3600).

Each browser has its own session. Lock removes that browser's cookie; a copied cookie remains valid until expiry or `UPLOAD_SECRET` rotation. Rotating the secret invalidates all sessions and changes the operator access key. Existing sessions from the previous Redis-backed implementation must unlock again. Backend endpoints must also enforce their own write protection.

Set `OPERATOR_TOKEN` on the app server to the same value as the backend. It is separate from `UPLOAD_SECRET` and must not use a `NEXT_PUBLIC_` prefix or be placed in browser code. The app forwards it only for authenticated writes. In production, `NEXT_PUBLIC_API_URL` must resolve to an HTTPS backend for writes; write redirects are rejected, so configure the final backend URL directly. Development permits HTTP. Keep the app's `UPLOAD_MULTIPART_THRESHOLD`, `UPLOAD_MULTIPART_MAX_SIZE`, and `UPLOAD_SINGLE_MAX_SIZE` aligned with the backend; their defaults are 100 MiB, 1 GiB, and 500 MiB respectively.

For direct uploads and playback, configure the backend's `S3_PUBLIC_ENDPOINT` to an origin reachable by the browser. An HTTPS app requires an HTTPS storage endpoint. Allow the app origin in storage CORS and expose the `ETag` response header for multipart uploads.

The optional backend queue dashboard uses separate `DASHBOARD_USER` and `DASHBOARD_PASSWORD` Basic credentials and is read-only. Expose it only over HTTPS and restrict access to a trusted internal network.
