# SplitEase — Phase 1 upgrade

This update keeps the existing SplitEase expense-splitting and personal-expense features, adds a modern responsive interface, and introduces group chat plus one-to-one private chats.

## What's included
- Modern, wider responsive layout and refreshed colours, cards, buttons and spacing.
- Existing sign-in, group creation/joining, equal expense splitting, balances, personal expenses, category totals and WhatsApp invite remain in place.
- New **Chat** tab inside each group for real-time group messages.
- New **Messages** tab on the home screen for private conversations with people found in your groups.
- Message timestamps, sender labels, message length limits and auto-scroll to the latest message.
- Firestore rules for group messages and private chats, plus tighter checks on group expense participants and payer.

## Firebase setup required
The chat UI will not work until the updated Firestore rules are published:

1. Open your Firebase project.
2. Go to **Firestore Database → Rules**.
3. Replace the rules with the contents of `firestore.rules` and click **Publish**.
4. Confirm **Authentication → Sign-in method → Email/Password** is enabled.
5. Keep your existing values in `firebase-config.js`.

The app currently uses username-based Firebase Auth addresses (`username@billsplitter.app`). This is how the original site works; it does not provide password-reset email functionality.

## Test checklist
Use two separate test accounts:
1. Create a group with account A.
2. Join the group using its six-character code from account B.
3. Open the group → **Chat** and send messages from both accounts.
4. Return home → **Messages** → select a person from your groups.
5. Send a private message and confirm it appears in the other account's inbox.

## Important notes
- Private conversations can be started with people who share at least one group with you. The other participant must have an account and sign in to see the chat.
- Existing expense data is not migrated or deleted.
- This is Phase 1 of the gradual upgrade. Expense editing, custom split amounts, settlement recording, notifications and profile/settings screens are not included yet.
- Review the Firestore rules before deploying to production. The rules protect chat reads/writes by membership/participant, but this is a starter implementation rather than a full abuse-prevention system.
