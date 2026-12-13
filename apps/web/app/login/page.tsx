"use client";

import type { ReactNode } from "react";
import { AuthForm } from "@/components/AuthForm";
import { logIn } from "@/lib/api";

export default function LoginPage(): ReactNode {
  return <AuthForm mode="login" submit={logIn} />;
}
