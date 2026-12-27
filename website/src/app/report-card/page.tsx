import { ReportCardPage } from "~/components/record/report-card";
import { docMetadata } from "~/components/docs/doc-view";
import { RECORD_PAGE } from "~/lib/record/site";

export const metadata = docMetadata(RECORD_PAGE);

export default function Page() {
  return <ReportCardPage />;
}
