import { prisma } from "@/server/db/prisma";
import { TERMS_VERSION } from "@/shared/terms";
import { nowDate } from "@/shared/utils/now";

// Record that this account agreed to the terms as they read right now. The
// version is what `serverKeyAccess` compares, so agreeing to an older text
// stops counting the moment the text changes.
export async function acceptTerms(userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { termsAcceptedAt: nowDate(), termsAcceptedVersion: TERMS_VERSION },
  });
}
