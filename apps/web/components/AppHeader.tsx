"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { logOut } from "@/lib/api";

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";

/** The bar at the top of every signed-in page: name, Chat / Documents, account, sign out. */
export function AppHeader({ email, page }: { email: string; page: "chat" | "documents" }): ReactNode {
  const router = useRouter();

  async function onLogout(): Promise<void> {
    try {
      await logOut();
    } finally {
      router.replace("/login/");
    }
  }

  const tab = (href: string, name: string, active: boolean): ReactNode =>
    active ? (
      <span aria-current="page" className="rounded-md bg-slate-100 px-3 py-1.5 font-medium text-slate-900">
        {name}
      </span>
    ) : (
      <Link href={href} className={`rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 ${FOCUS}`}>
        {name}
      </Link>
    );

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5">
      <Link href="/chat/" className={`flex items-center gap-2 rounded-md font-semibold tracking-tight ${FOCUS}`}>
        <span aria-hidden className="grid size-7 place-items-center rounded-lg bg-indigo-600 text-sm text-white">
          D
        </span>
        Document research
      </Link>
      <nav aria-label="Main" className="flex items-center gap-1 text-sm">
        {tab("/chat/", "Chat", page === "chat")}
        {tab("/documents/", "Documents", page === "documents")}
      </nav>
      <div className="flex items-center gap-3 text-sm">
        <span className="hidden max-w-56 truncate text-xs text-slate-500 sm:inline">{email}</span>
        <button
          type="button"
          onClick={() => {
            void onLogout();
          }}
          className={`rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 ${FOCUS}`}
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
