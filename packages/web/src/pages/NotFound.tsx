// A path the registry does not know: said plainly, with the way back.
import { Link, useLocation } from "react-router";
import { to } from "../app/links";
import { PageHeader } from "../components/page";
import { Button } from "../components/ui/button";

export function NotFound() {
  const { pathname } = useLocation();
  return (
    <>
      <PageHeader title="Not found" description={`githubai has no page at ${pathname}.`} />
      <Button asChild variant="outline">
        <Link to={to.home()}>Go to Home</Link>
      </Button>
    </>
  );
}
