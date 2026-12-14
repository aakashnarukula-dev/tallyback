# TallyBack

TallyBack is a Firebase/Vite web app with provider callbacks on Vercel. Follow [Local setup](README.md#local-setup) with Node 22 or later. From the root run `npm ci`, configure the local Firebase web values, then run `npm run dev`. Verify with `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`. The Firestore rules have a separate `npm run test:firestore-rules` command.

Follow [provider setup](README.md#provider-setup) for Truecaller and account callbacks. Use fixture accounts and a test project when checking ledger writes, session revocation or payment proof.
