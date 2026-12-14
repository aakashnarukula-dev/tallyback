# TallyBack

TallyBack is a lightweight shared ledger for money borrowed, lent, and split between people you know.

## What it includes

- Phone-number-only sign-in with Firebase SMS OTP.
- Profile-menu **Sign out of all devices** revokes all refresh tokens and broadcasts a private session cutoff. Connected devices running the current app return to sign-in immediately; offline devices sign out when they reconnect. Firestore and Storage rules also reject revoked sessions without waiting for ID-token expiry.
- Automatic Truecaller sign-in on supported Android browsers, with SMS as fallback and no separate login button.
- **You owe me** and **I owe you** ledgers shared by the two mobile numbers on each entry.
- **Dues** view combines direct loans and every split share, grouped by person.
- Android device-contact import with manual fallback.
- One ledger per person, with every due added inside that person instead of re-entering contact details.
- Multiple dues per person with amount, occasion, payment method, date, partial payments, and settlement status.
- Creator-only due deletion with confirmation and payment-proof cleanup from both ledgers.
- One private payment screenshot per due or payment, shared only with that entry's participants.
- Split-payment owner workspace for creating a collection, adding members, copying its public link, and recording offline payments.
- Public `/split/:id` payment pages with live progress and a direct UPI payment link to the organizer.
- Automatic ledger entries for every split member; settling from Dues or an owner-recorded payment settles the same linked split share.
- Direct UPI payments with no fees: each person can save a UPI ID from the profile menu, and anyone who owes them gets a **Pay via UPI** button (plus a QR code and copyable UPI ID) that opens their UPI app with the amount filled in. Money moves bank to bank; the payer then attaches the UPI screenshot and the receiver approves it.

## Architecture

The Vite/React client is hosted by Firebase Hosting. Firebase Authentication and Cloud Firestore provide identity and live data. Each user's saved people live under `users/{uid}/contacts`. Firebase Storage keeps payment screenshots private behind participant-only rules. The server-only Truecaller callback, and Firebase custom-token minting run in the `tallyback-server` Vercel project under the Aakash Vercel account.

Server-owned `authSessions/{uid}` documents store the revocation cutoff in seconds. Clients may listen only to their own document and cannot write it. Fresh authentication after the cutoff restores access; token refresh alone does not. The API verifies revocation before authenticated operations.

Contact numbers are stored under each split's private `contacts` subcollection. The public split document contains only display names, share amounts, and payment status. Firestore rules scope the ledger to participants and the split editor to its owner. UPI IDs live in `upiProfiles/{phone}`, which only the owner can write and any signed-in member can read so they can pay that person.

On Android, TallyBack prewarms the Truecaller request while authentication loads. A transparent one-use activation layer then launches the prepared deep link from the first real touch, satisfying Chrome's requirement that external apps open from a user gesture without exposing a separate Truecaller button.

## Local setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Fill the Firebase Web app values in `.env.local` and set:

```text
VITE_API_BASE=https://tallyback-server.vercel.app
```

Payment-proof previews use authenticated browser downloads. Apply `storage.cors.json` to the Firebase bucket when adding a new web origin.

Device contacts use the browser Contact Picker API. Supported Android browsers ask users to choose which contacts to share; selected names and mobile numbers then remain saved in TallyBack. Other browsers use manual contact entry.

## Provider setup

### Truecaller

Create a **Web** application in the Truecaller developer console with:

- App name: `TallyBack`
- App domain: `tally-back.web.app`
- Callback URL: `https://tallyback-server.vercel.app/api/truecaller/callback`

Then add the generated key to the production Vercel project:

```bash
vercel env add TRUECALLER_PARTNER_KEY production
vercel env add TRUECALLER_PARTNER_NAME production
```

Redeploy the API after adding the key. Truecaller mobile-web verification runs on Android; other devices use the SMS path.

## Verification and deployment

Payment approvals require a positive amount in whole paise. Values below one
paisa are rejected instead of being saved as a zero-value payment.
Use `npm ci` to install the pinned application and test dependencies.

Every push to `main` runs lint, typecheck, unit tests and the Firestore rules tests in GitHub Actions (`.github/workflows/deploy.yml`), then deploys the Firestore rules, Storage rules and site to Firebase. Pull requests run the checks only. The deploy job needs these repository secrets and skips with a warning until they exist:

- `FIREBASE_SERVICE_ACCOUNT_TALLY_BACK`: a service account JSON key for `tally-back` (`firebase init hosting:github` creates one) with the **Firebase Admin** role so it can publish rules as well as hosting.
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`: the same values as `.env.local`.

To deploy by hand:

```bash
npm run build
firebase deploy --project tally-back --only firestore:rules,storage,hosting
vercel deploy --prod
```

Production URLs:

- App: <https://tally-back.web.app>
- API health: <https://tallyback-server.vercel.app/api/health>
