# ADR-0001 · Mobile: Kotlin Multiplatform + Compose Multiplatform UI

**Status:** Accepted (2026-10-03, OQ-1) · **Sources:** ARCH p.11, HO-2 platform notes, C-1

## Context

ARCH contradicts itself: the diagram says React Native or Flutter, while the stack table says KMP. The handoff assumes KMP with native viewers and asks for a set of platform-specific details:
- iOS: filled tab icon, sheets with detents, Face ID, Dynamic Type.
- Android: indicator pill, predictive back, BiometricPrompt.

The team is small and the plan is 12 weeks.

## Decision

**Architecture**
- KMP with **Compose Multiplatform** for all screens.
- Two Gradle modules plus an iOS host:
  - `shared`: domain, data and presentation logic, no Compose dependency.
  - `composeApp`: design system, screens, navigation.
  - `iosApp`: Xcode host.
- If the current JetBrains template requires a separate Android application module, add `androidApp` as well.

**Libraries**

| Concern | Choice |
|---|---|
| Presentation state | AndroidX `lifecycle-viewmodel` (KMP), with one immutable `StateFlow<UiState>` per screen plus one-shot effects |
| Navigation | JetBrains `navigation-compose`, type-safe routes. The viewer is one route taking `(documentId, page, highlight, origin)`. Back restores origin state via saved state. |
| Dependency injection | Koin |
| Networking | Ktor (OkHttp engine on Android, Darwin on iOS), plus the SSE plugin |
| Local database | SQLDelight (ADR-0011) |
| Serialisation | kotlinx.serialization |
| Dates | kotlinx-datetime |
| Images | Coil 3 |
| Logging | Kermit |
| Hashing | okio SHA-256 (common code) |

**Native via `expect`/`actual`**

| Capability | Android | iOS |
|---|---|---|
| PDF page bitmaps | `PdfRenderer` | CGPDF / PDFKit |
| Document picker | System picker | System picker |
| Camera scan | ML Kit Document Scanner | VisionKit |
| Background upload | WorkManager | Background `URLSession` |
| Secure storage | Keystore | Keychain |
| Biometrics | `BiometricPrompt` | LocalAuthentication |
| Connectivity | Platform API | Platform API |
| Push | FCM | APNs |
| Share import | Share target | Share Extension (thin Swift; files handed over through the App Group container) |

**Platform-adaptive components**
- `AdaptiveNavigationBar`: iOS filled icon; Android indicator pill.
- `AdaptiveSheet`: detents on iOS.
- `AdaptiveBack`: Android predictive back.

**Versions:** latest stable at Stage 0, pinned in `gradle/libs.versions.toml`.

## Consequences

**Benefits**
- One UI codebase.
- Tokens are implemented once as a `DocVaultTheme`.
- Search merge, citation/viewer state, sync and upload queue logic are shared and unit-tested once.

**Costs**
- iOS feel depends on deliberate adaptation.
- iOS scrolling performance on long card lists must be profiled (R-15).
- If sheets fall short, use a UIKit interop fallback.

**Toolchain**
- iOS builds need Xcode selected.
- Gradle runs on JDK 21 (Android Studio JBR).

## Alternatives

- **Compose (Android) + SwiftUI (iOS) over shared KMP logic.** Best native feel, about 1.7× the UI work, two UIs to keep in step with one design.
- **React Native / Flutter.** Contradicts the stack table, the handoff and the brief.

## Stage 0 implementation notes (2026-10-03)

- **Module layout follows the official AGP 9 template:**
  - `shared` (KMP library: logic **and** Compose UI, organised by package);
  - `androidApp` (AGP 9 doesn't allow the application plugin in a KMP module);
  - `iosApp`.

  The planned `shared` / `composeApp` split was dropped: on an Intel build machine the extra framework module costs build time and buys nothing that packages don't already give.
- **Versions:** Kotlin 2.4.20, Compose Multiplatform 1.12.1, Material3 1.12.0-alpha03 (no stable 1.12 yet), AGP 9.4.1, Gradle 9.8.0. compileSdk 37 is required by current Compose/Material3 AARs; targetSdk stays 36.
- **iOS x86_64:** Compose Multiplatform ≥ 1.11 publishes no x86_64 simulator artifacts (the last was 1.10.3), and Kotlin marks Intel macOS hosts as deprecated. iOS targets are `iosArm64` and `iosSimulatorArm64`.
  - On this Intel Mac the app compiles, links and builds with Xcode, but can't run in a simulator.
  - **Decided 2026-10-03:** iOS launch and UI verification run on GitHub Apple-silicon runners (`ios.yml`, `macos-15`). Current Compose versions are kept; the Intel Mac is used for building and linking only.
