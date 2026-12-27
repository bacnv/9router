export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer");
    initConsoleLogCapture();

    // Server-only: lets capabilities.js read the synced catalog without pulling
    // node:fs from the dashboard's browser bundle.
    const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
    await installCatalogSource();

    // Server-only: the caps a user declared for a custom model live in the
    // database; handed to capabilities.js the same way.
    const { installCustomCapsSource } = await import("open-sse/providers/customCapsOverride.js");
    await installCustomCapsSource();

    // Server-only: live CodeBuddy model metadata from /v3/config overlays the
    // static capabilities/levels tables; warm it in the background so chat
    // requests (which never hit /v1/models) see current limits too.
    const { installCodeBuddyMetadataSource } =
      await import("open-sse/providers/codebuddyMetadataOverride.js");
    installCodeBuddyMetadataSource();

    const { startModelCatalogSync, startProviderModelSync } = await import("@/lib/modelCatalog/sync.js");
    startModelCatalogSync();
    startProviderModelSync();

    // Bring the background schedulers up at server boot rather than waiting for
    // the first page render. The root layout imports bootstrap too, but a layout
    // only runs when a page is requested — in a container nobody opens a
    // dashboard on, the quota auto-ping and MITM/tunnel watchdogs never started
    // at all. bootstrap.js is a no-op after the first call (global guard), so
    // whichever of the two paths wins, the work happens exactly once.
    //
    // Importing the source file from custom-server.js is not an option: the
    // runtime image ships src/ without the sibling modules these files import,
    // so those imports throw. Here the alias-resolved graph is already bundled.
    await import("@/shared/services/bootstrap.js");
  }
}
