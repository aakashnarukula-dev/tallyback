# TallyBack

TallyBack is a lightweight shared ledger for money borrowed, lent, and split between people you know.

## What it includes

- Phone-number-only sign-in with Firebase SMS OTP.
- Profile-menu **Sign out of all devices** revokes all refresh tokens and broadcasts a private session cutoff. Connected devices running the current app return to sign-in immediately; offline devices sign out when they reconnect. Firestore and Storage rules also reject revoked sessions without waiting for ID-token expiry.
- Optional Truecaller sign-in on supported Android browsers, alongside SMS.
- **You owe me** and **I owe you** ledgers shared by the two mobile numbers on each entry.
- **Dues** view combines direct loans and every split share, grouped by person.
- Android device-contact import with manual fallback.
- One ledger per person, with every due added inside that person instead of re-entering contact details.
- Multiple dues per person with amount, occasion, payment method, date, partial payments, and settlement status.
- Creator-only due deletion with confirmation and payment-proof cleanup from both ledgers.
- One private payment screenshot per due or payment, shared only with that entry's participants.
- Split-payment owner workspace for creating a collection, adding members, copying its public link, and recording offline payments.
- Public `/split/:id` payment pages with live progress and a direct UPI payment link to the organizer. A new payment link starts paused and the owner can publish it.
- A pending split share becomes a shared due when the owner adds the member’s mobile number. An unstarted share can be corrected or withdrawn. Existing repayments and reviews lock the participant binding.
- Direct UPI payments with no fees: each person can save a UPI ID from the profile menu, and anyone who owes them gets a **Pay via UPI** button (plus a QR code and copyable UPI ID) that opens their UPI app with the amount filled in. Money moves bank to bank; the payer then attaches the UPI screenshot and the receiver approves it.

## Architecture

The Vite/React client is hosted by Firebase Hosting. Firebase Authentication and Cloud Firestore provide identity and live data. Each user's saved people live under `users/{uid}/contacts`. Firebase Storage keeps payment screenshots private behind participant-only rules. The server-only Truecaller callback, and Firebase custom-token minting run in the `tallyback-server` Vercel project under the Aakash Vercel account.

Server-owned `authSessions/{uid}` documents store the revocation cutoff in seconds. Clients may listen only to their own document and cannot write it. Fresh authentication after the cutoff restores access; token refresh alone does not. The API verifies revocation before authenticated operations.

Contact numbers are stored under each split's private `contacts` subcollection. The public split document includes the organizer, description, participant display names, share amounts and payment status. When shared, it includes the organizer’s payment handle if one is saved. Firestore rules scope the ledger to participants and the split editor to its owner. UPI IDs live in `upiProfiles/{phone}`. Only the verified owner can write a profile. Signed-in members can fetch an individual profile by number for payments and the directory cannot be listed.

On supported Android browsers, the sign-in page prepares Truecaller and launches it when the user selects Continue with Truecaller.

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

For browser checks with fixture accounts, use the demo project and Auth, Firestore, and Storage emulators:

```bash
firebase emulators:start --only auth,firestore,storage --project demo-tallyback
```

In a second terminal, use `VITE_FIREBASE_EMULATORS=true` with demo Firebase values and run `npm run dev`. The Auth Emulator supplies phone codes locally.

## Provider setup

### Firebase SMS

Enable Phone in Firebase Authentication, authorize the Hosting domains, allow India in the SMS region policy, and keep the `tally-back` project linked to Cloud Billing. Firebase requires linked billing to send real verification texts. The Auth Emulator can test the sign-in and profile flow without sending SMS.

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

## Optional Gmail suggestions

Each signed-in user can choose Connect Gmail or Manage Gmail from the profile
picture menu on any main page. Use Add second Gmail account for a second
mailbox. Both feed one private review list on Dues. The
browser requests only gmail.readonly via Google Identity Services. Firebase
phone identity remains authoritative. Never substitute a shared mailbox,
service account, client secret, admin token or Google sign-in provider.

1. In the release Google Cloud project enable Gmail API. Configure Google
   Auth Platform for an external audience, with a monitored support address,
   homepage on the Hosting origin and privacy URL at /privacy. Declare
   https://www.googleapis.com/auth/gmail.readonly in Data Access.
2. Create a Web OAuth client with the exact authorized JavaScript origin
   https://tally-back.web.app. Use separate development credentials for local
   testing. Set the public client ID as the GitHub Actions repository variable
   VITE_GMAIL_CLIENT_ID and run Check and deploy. No OAuth secret is used.
3. While in Testing, add only consenting test accounts. Before general access,
   complete Google's restricted-scope verification and any required security
   assessment. The client processes mail on device, but accepted information
   and receipt images are sent to Firebase. Disclose that transfer in review.
   See https://developers.google.com/workspace/gmail/api/auth/scopes and
   https://developers.google.com/workspace/workspace-api-user-data-developer-policy.

Each suggestion displays the Gmail delivery date and time in IST. It can
differ from the bank posting time. The last completed check appears per inbox.
The visible tab checks up to 300 matching messages from the last 30 days per
inbox every five minutes. In tab-only mode each access token stays in memory.
On-device classification uses synthetic examples and can use an installed
browser language model. Background processing uses the same deterministic
matching and spending filters without an external AI service.

### Optional persistent connections

Set up the Firebase backend before enabling the client. Only use a separate
web OAuth client for the production origin, with the Gmail read-only scope.
Google Testing grants for Gmail expire in seven days. Revocation or expiry
requires the affected account to reconnect. The previous short-lived grants
cannot be migrated silently. Update the privacy disclosure and obtain the
applicable Google verification before broad distribution.

- Store a JSON object with `id`, `secret` and `key` (an independent, random
  32-byte base64 encryption key) via `firebase functions:secrets:set
  TALLYBACK_GMAIL --data-file -`. Keep the key stable across client secret
  changes. Replacing it requires migrating encrypted records first.
- Use a dedicated `gmail-runtime` service account with Cloud Datastore User,
  Firebase Authentication Viewer and Secret Manager Secret Accessor on
  `TALLYBACK_GMAIL` only. Give the build account Cloud Run Builder and
  keep it out of the secret's access policy.
- Run `npm ci`, `npm ci --prefix functions`, then `firebase deploy --project
  tally-back --only firestore:indexes,functions:gmail`. The functions build
  bundles the shared parser locally. Keep `gcp-build` empty because the
  shared source is outside the uploaded directory.
  The Firebase CLI deploys this codebase separately
  from Hosting. Deploy it again when shared scanning logic changes.
- The project uses domain-restricted sharing. Leave the invoker IAM binding
  private. For the browser endpoint only, use
  `gcloud run services update gmailsync --project tally-back --region asia-south1 --no-invoker-iam-check`.
  Verify that an unsigned list request from the allowed origin reaches
  Firebase authentication and returns 401. Keep the invoker check enabled
  on `gmailschedule` with only the runtime identity as invoker.
- Configure the public client ID in the GitHub Actions variable
  `VITE_GMAIL_OFFLINE_CLIENT_ID` and run Check and deploy. Without it the
  frontend keeps its original tab-only behavior. Never expose a client
  secret, encryption key or refresh token through Vite or GitHub.
- The server checks Firebase sessions and the verified number. Only Admin SDK
  code can read encrypted grants and payment candidates under
  `gmailPrivate/{uid}/gmailInboxes/{id}`. Scheduled checks run every 15
  minutes and stop for expired, deleted or disabled accounts. The job picks
  the oldest due inboxes first, up to 100 per run. Monitor backlog as usage
  grows. Disconnect removes the grant and its cache and requests revocation
  from Google. Sign-out alone leaves the user's opt-in active.

For matching alerts, the user checks the participant number, chooses a due
or a new loan, previews the image and explicitly confirms sharing. An original
receipt image is re-encoded to remove metadata. A redacted excerpt is labelled
as such. Incoming money can reduce an existing receivable, never create debt
on another user's behalf. A borrower must still receive lender approval.
Unmatched credits stay private. Owner-only users/{uid}/mailDecisions stores
only a timestamp and outcome under a digest scoped to UID, sender domain,
direction, amount and transaction reference (or RFC Message-ID). When neither
identifier exists, Gmail message IDs are scoped to the mailbox. Earlier
mailbox-specific decisions are still checked for each connected account. Skips can be restored. Accepted decisions are create-only
and written atomically with the normal ledger action. Separate alerts without
a common reference can still require manual duplicate review.

Authenticated Indus Appstore home tuition receipts require an explicit
recipient choice even when only one contact has the matching mobile suffix.
Check the transfer plus convenience fee against the subject total in paise.
Only the transfer amount is proposed. No card digits are used for matching.

Run npm test and npm run test:firestore-rules. The Gmail fixtures use fake
messages, OAuth and local model responses. For live checks, use a consenting
Google tester and inspect suggestions without submitting real ledger entries.
