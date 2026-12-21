"use client";

import { signOut } from "next-auth/react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { L } from "@/features/labels/label-ui";

export function LogoutButton() {
  return <DropdownMenuItem onSelect={() => void signOut({ callbackUrl: "/login" })}><L k="nav.profile.sign_out" /></DropdownMenuItem>;
}
