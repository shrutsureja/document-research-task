"use client";

import type { ReactNode } from "react";
import { AuthForm } from "@/components/AuthForm";
import { signUp } from "@/lib/api";

export default function SignupPage(): ReactNode {
  return <AuthForm mode="signup" submit={signUp} />;
}
