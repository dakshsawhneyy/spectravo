import { DocView, metadataFor } from "~/components/docs/doc-view";

export const metadata = metadataFor("install");

export default function Page() {
  return <DocView slug="install" />;
}
