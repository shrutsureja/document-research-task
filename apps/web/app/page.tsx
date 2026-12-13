"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { getMe } from "@/lib/api";

/** Sends the visitor to their documents when signed in, otherwise to the login page. */
export default function Home(): ReactNode {
  const router = useRouter();
  useEffect(() => {
    getMe()
      .then((user) => router.replace(user ? "/documents/" : "/login/"))
      .catch(() => router.replace("/login/"));
  }, [router]);
  return <p className="p-6 text-sm text-slate-500">Loading…</p>;
}
