/** «التوصيل»: the brand's delivery companies, their keys and rates (lib/delivery). */
import DeliveryManager from "@/components/facebook/delivery-manager";
import { getCurrentWorkspaceContext, hasWorkspaceRole } from "@/lib/workspace-access";

export default async function DeliveryPage() {
  const context = await getCurrentWorkspaceContext();
  return <DeliveryManager canManage={context ? hasWorkspaceRole(context.role, "MEMBER") : false} />;
}
