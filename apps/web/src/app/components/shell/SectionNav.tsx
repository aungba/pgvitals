import Link from "next/link";
import { pageHref, type NavGroup, type NavLocation } from "../../lib/navigation";

/** The pages of a menu group. Not needed for a group with one page. */
export default function SectionNav({
  location,
  group,
  className,
  onOpen,
}: {
  location: NavLocation;
  group: NavGroup;
  className: string;
  onOpen: (href: string) => void;
}) {
  if (group.pages.length < 2) return null;

  return (
    <nav aria-label={`${group.label} pages`} className={className}>
      {group.pages.map((page) => (
        <Link
          key={page.segment}
          href={pageHref(location.dbId, page)}
          prefetch
          onNavigate={(e) => {
            e.preventDefault();
            onOpen(pageHref(location.dbId, page));
          }}
          aria-current={page === location.page ? "page" : undefined}
        >
          {page.label}
        </Link>
      ))}
    </nav>
  );
}
