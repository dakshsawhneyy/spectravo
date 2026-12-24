import { DocsFrontView, docsHomeMetadata } from "~/components/docs/doc-view";

export const metadata = docsHomeMetadata();

export default function Page() {
  return <DocsFrontView />;
}
