# Ads, Premium and crash reports: what you need to set up

Built 2026-10-09 (branches `feature-ads-premium`). Everything works in development without accounts, using Google's test ad ids, a fake purchase verifier and Crashlytics switched off. To go live, do the steps below. None of them cost money, except the one-time Google Play developer registration ($25), if you haven't done that yet.

## Decisions (yours, 2026-10-09)

- Premium is a **one-time purchase** (about $5) that removes ads on every phone signed in to the account.
- Ads are **banners on list screens only**: Library, a category, Favourites, the Categories grid and Search results. They never appear inside a document, the viewer, Ask, sign-in or settings. There are no full-screen ads.
- Ads are **personalised where the user consents**. Google's consent form (UMP) is shown where the law requires it (EEA, UK, Switzerland), and "Ad privacy choices" appears in Profile where it's required.
- Purchases are **verified by the server** and recorded on the account.

## 1. AdMob (ads)

1. Create an AdMob account and add the Android app (package `app.docvault`).
2. Create one **banner** ad unit.
3. In AdMob → Privacy & messaging, create a **GDPR consent message** (and a US-states message if you want it). The app shows whatever you configure there.
4. Build with your ids (they aren't secrets, but they aren't committed either):
   ```
   ./gradlew :androidApp:assembleRelease -Pdocvault.admobAppId=ca-app-pub-XXXX~YYYY -Pdocvault.admobBannerId=ca-app-pub-XXXX/ZZZZ
   ```
   Without them the build uses Google's published test ids: test ads only, nothing earned.
5. Add `app-ads.txt` on your website once you have a domain (AdMob shows the line to add).

## 2. Google Play (Premium)

1. In Play Console → Monetize → **In-app products**, create a one-time product with id **`premium_lifetime`** (or another id, set as `PREMIUM_PRODUCT_ID` on the server), and set the price (e.g. $4.99). Prices per country are set there, with no app update needed.
2. Upload a build to the **Internal testing** track, and add yourself as a **license tester**, so test purchases cost nothing. Purchases only work for builds installed from Play.
3. Create a Google Cloud **service account**. In Play Console → Users and permissions, invite its email with **View financial data** and **Manage orders and subscriptions**.
4. Download its JSON key and put it on the server **yourself**, for example `/etc/docvault/play-service-account.json` (never commit it, and don't paste it anywhere). Then set:
   ```
   BILLING_VERIFIER=google
   PLAY_SERVICE_ACCOUNT_FILE=/etc/docvault/play-service-account.json
   PLAY_PACKAGE_NAME=app.docvault
   PREMIUM_PRODUCT_ID=premium_lifetime
   ```
   The server refuses to start in production with the fake verifier.

Not built yet: Play's **real-time developer notifications** (Pub/Sub). Without them, a refund given later in Play Console doesn't remove Premium automatically.

## 3. Firebase (crash reports)

1. In the Firebase project (the same one as push notifications), add the Android app `app.docvault`.
2. Download **`google-services.json`** to `doc-vault-mobile/androidApp/` (gitignored). That switches on both push and Crashlytics in the build.
3. Crash reports are sent only from release builds, and only while the user leaves "Send crash reports" on in Profile (on by default). No user id, email or document content is attached.

## 4. Store listing and policies (before release)

- **Privacy policy** and the Play **Data safety** form must say:
  - the app shows ads (AdMob) and may use the advertising ID with consent;
  - it collects crash data (Crashlytics);
  - purchases are processed by Google Play.
- Mark the app as **containing ads** in Play Console.
- iOS isn't wired yet (AdMob, StoreKit and Crashlytics SDKs go in the Xcode project). App Tracking Transparency would be needed there for personalised ads.
