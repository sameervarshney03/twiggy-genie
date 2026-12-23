import { USER_DIETS } from "@twiggy/shared";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
      <div className="rounded-xl border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <p className="text-xs font-semibold uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
          Phase 1A · Development Foundation
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Twiggy Genie</h1>
        <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-300">
          Workspace, shared domain schemas, Express API shell, and Next.js App Router scaffold are
          initialized. Commerce API, authentication, MCP server, and Genie agent features are not
          implemented yet.
        </p>
        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
          Loaded shared dietary contracts: {USER_DIETS.join(", ")}.
        </p>
      </div>
    </main>
  );
}
