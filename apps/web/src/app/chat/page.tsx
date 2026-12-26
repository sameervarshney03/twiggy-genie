"use client";

import React from "react";
import { AuthGate } from "@/components/auth-gate";
import { ChatWorkspace } from "@/components/chat-workspace";

export default function ChatPage() {
  return (
    <AuthGate requireCompleteProfile>
      {({ session, profile }) => <ChatWorkspace userName={session.user.name} profile={profile!} />}
    </AuthGate>
  );
}
