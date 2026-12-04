import { Vo3D } from "~/components/vo-3d";

// Character lab: preview the 3D character before it goes into the page.
export default function Lab() {
  return (
    <main className="grid min-h-svh gap-6 p-8 lg:grid-cols-[1.4fr_1fr]">
      <div className="relative overflow-hidden rounded-[32px] bg-[radial-gradient(80%_70%_at_50%_30%,#eafaf3,#f7f7f5)] [[data-theme=dark]_&]:bg-[radial-gradient(80%_70%_at_50%_30%,#14261f,#0b0d0c)]">
        <Vo3D className="h-[640px] w-full" />
      </div>
      <div className="grid gap-6">
        <div className="overflow-hidden rounded-[28px] bg-[#0d0f0e]">
          <Vo3D className="h-[300px] w-full" mood="cheer" />
        </div>
        <div className="overflow-hidden rounded-[28px] bg-[#ecebff]">
          <Vo3D className="h-[300px] w-full" mood="sleepy" />
        </div>
      </div>
    </main>
  );
}
