"use client";

import React from "react";
import { useParams } from "next/navigation";
import { AuthGate } from "@/components/auth-gate";
import { ChatWorkspace } from "@/components/chat-workspace";

export default function ConversationPage() {
  const params = useParams<{ conversationId: string }>();
  const conversationId =
    typeof params.conversationId === "string" ? params.conversationId : undefined;

  return (
    <AuthGate requireCompleteProfile>
      {({ session, profile }) => (
        <ChatWorkspace
          userName={session.user.name}
          profile={profile!}
          initialConversationId={conversationId}
        />
      )}
    </AuthGate>
  );
}
