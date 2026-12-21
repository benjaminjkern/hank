import { prisma } from "@/server/db/prisma";
import { getCurrentUser } from "@/server/platform/auth/currentUser";
import { allowUserApiKeys, inviteOnly } from "@/server/platform/deployment";

import { SettingsView } from "./SettingsView";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getCurrentUser();
  const row = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: {
      anthropicKeyHint: true,
      anthropicKeyUpdatedAt: true,
      deepseekKeyHint: true,
      deepseekKeyUpdatedAt: true,
    },
  });
  // The session's answer is the effective one, matching what the key resolvers
  // will actually do — the raw column alone would tell a user they have no
  // access on an instance that shares its key with everyone.
  const serverKey = user.canUseServerKey;
  return (
    <SettingsView
      identity={{
        name: user.name,
        email: user.email,
        image: user.image,
        isAdmin: user.isAdmin,
      }}
      anthropicKey={{
        hint: row.anthropicKeyHint,
        updatedAt: row.anthropicKeyUpdatedAt
          ? row.anthropicKeyUpdatedAt.toISOString()
          : null,
        canUseServerKey: serverKey,
      }}
      deepseekKey={{
        hint: row.deepseekKeyHint,
        updatedAt: row.deepseekKeyUpdatedAt
          ? row.deepseekKeyUpdatedAt.toISOString()
          : null,
        canUseServerKey: serverKey,
      }}
      allowUserApiKeys={allowUserApiKeys}
      inviteOnly={inviteOnly}
    />
  );
}
