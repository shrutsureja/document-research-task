"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { credentialsSchema, type Credentials, type PublicUser } from "@app/shared";
import { ApiRequestError } from "@/lib/api";

interface Props {
  mode: "login" | "signup";
  submit: (creds: Credentials) => Promise<PublicUser>;
}

export function AuthForm({ mode, submit }: Props): ReactNode {
  const router = useRouter();
  const id = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isLogin = mode === "login";

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    const parsed = credentialsSchema.safeParse({ email, password });
    if (!parsed.success) {
      setError(isLogin ? "Email or password is incorrect." : (parsed.error.issues[0]?.message ?? "Check your details."));
      return;
    }
    setBusy(true);
    try {
      await submit(parsed.data);
      router.replace("/documents/");
    } catch (err: unknown) {
      setError(err instanceof ApiRequestError ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6">
      <h1 className="mb-1 text-2xl font-semibold">{isLogin ? "Sign in" : "Create an account"}</h1>
      <p className="mb-6 text-sm text-slate-600">Answers come only from your own documents, with their sources.</p>
      <form
        onSubmit={(e) => {
          void onSubmit(e);
        }}
        noValidate
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      >
        <div>
          <label htmlFor={`${id}-email`} className="mb-1 block text-sm font-medium">
            Email
          </label>
          <input
            id={`${id}-email`}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          />
        </div>
        <div>
          <label htmlFor={`${id}-password`} className="mb-1 block text-sm font-medium">
            Password
          </label>
          <input
            id={`${id}-password`}
            type="password"
            autoComplete={isLogin ? "current-password" : "new-password"}
            required
            minLength={8}
            aria-describedby={isLogin ? undefined : `${id}-password-hint`}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          />
          {!isLogin && (
            <p id={`${id}-password-hint`} className="mt-1 text-xs text-slate-500">
              At least 8 characters.
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60"
        >
          {busy ? "Please wait…" : isLogin ? "Sign in" : "Create account"}
        </button>
      </form>
      <p className="mt-4 text-center text-sm text-slate-600">
        {isLogin ? "No account yet? " : "Already have an account? "}
        <Link href={isLogin ? "/signup/" : "/login/"} className="font-medium text-indigo-700 underline">
          {isLogin ? "Create one" : "Sign in"}
        </Link>
      </p>
    </main>
  );
}
