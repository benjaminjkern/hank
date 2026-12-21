import { redirect } from "next/navigation";

import { ApiKeyBlockerModal } from "@/client/components/ApiKeyBlockerModal";
import { ChatPanel } from "@/client/components/Chat/ChatPanel";
import { ChatHydrator } from "@/client/components/ChatHydrator";
import { SplitLayout } from "@/client/components/Layout/SplitLayout";
import { TopBar } from "@/client/components/Layout/TopBar";
import { LoadingOverlay } from "@/client/components/LoadingOverlay";
import { PanelUrlSync } from "@/client/components/PanelUrlSync";
import { RightPanel } from "@/client/components/RightPanel/RightPanel";
import { auth } from "@/server/platform/auth/config";
import { allowUserApiKeys, asksForTerms } from "@/server/platform/deployment";
import {
  isServerKeyBudgetSpent,
  loadServerKeyBudget,
} from "@/server/platform/runs/serverKeyBudget";
import { loadPanelView } from "@/server/views/panelView";
import { parsePanelUrl } from "@/shared/panelUrl";
import { initial } from "@/shared/utils/text";

// The app, at whichever panel view `path` names. Shared by `/` and
// `/dashboard/**` so the two are the same component — Next only re-runs this on
// a document load (Back / Forward restore the rendered tree without a server
// round trip), which is what lets the client push URLs freely between them.
export async function AppShell({ path }: { path: string }) {
  // Belt + suspenders with the proxy: if we get here without a session
  // (e.g. it didn't reload after edits), redirect cleanly instead of throwing.
  const session = await auth();
  if (!session?.user?.id) redirect("/signin");
  const user = {
    id: session.user.id,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
    image: session.user.image ?? null,
    isAdmin: session.user.isAdmin,
  };
  // Chat runs on DeepSeek, so the first-load gate keys on the DeepSeek key (own
  // key, or the server key when permitted — canUseServerKey gates BOTH
  // server keys). Best-effort only: it can't see whether DEEPSEEK_API_KEY is
  // actually set in the server env, so the authoritative gate is the runtime one
  // in runUserMessage (which yields NO_DEEPSEEK_KEY → missing_deepseek). Worst
  // case here is a brief modal the first turn corrects.
  const canChat = session.user.hasDeepseekKey || session.user.canUseServerKey;
  const [initialPanel, budget] = await Promise.all([
    loadPanelView(session.user.id, parsePanelUrl(path)),
    loadServerKeyBudget(session.user.id),
  ]);
  const initialApiKeyBlocker = !canChat
    ? session.user.termsPending
      ? "terms_pending"
      : "missing_deepseek"
    : isServerKeyBudgetSpent(budget)
      ? "budget_spent"
      : null;
  return (
    <>
      <ChatHydrator
        initialApiKeyBlocker={initialApiKeyBlocker}
        initialPanel={initialPanel}
        viewer={{
          initial: initial(user.name || user.email || "?"),
          image: user.image,
        }}
      />
      <PanelUrlSync />
      <SplitLayout
        top={<TopBar user={user} showTerms={asksForTerms} />}
        left={<ChatPanel />}
        right={<RightPanel />}
      />
      <ApiKeyBlockerModal
        allowUserApiKeys={allowUserApiKeys}
        hasServerKeyAccess={session.user.canUseServerKey}
      />
      <LoadingOverlay />
    </>
  );
}
