import { AccountPanel } from "@/components/AccountPanel";

export const metadata = { title: "Account · Diamond Pitch" };

export default function AccountPage() {
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-extrabold">Account</h1>
      <AccountPanel />
    </div>
  );
}
