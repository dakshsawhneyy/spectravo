import { DocView, metadataFor } from "~/components/docs/doc-view";

export const metadata = metadataFor("troubleshooting");

export default function Page() {
  return <DocView slug="troubleshooting" />;
}
