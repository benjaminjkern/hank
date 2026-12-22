import styled from "styled-components";

import { eased } from "@/client/components/ui/interaction";
import { panelLink } from "@/client/panelLink";

import { CompanyLogoChip } from "./CompanyLogoChip";

// A company as a link to its page: logo chip, then the name. Named quietly
// under something it owns (a role's header), or as the `heading` over what it
// owns (its roles on the role search's board). The negative left margin offsets
// the hover padding so the chip sits flush with the text around it.
const LinkButton = styled.button.attrs({ type: "button" })<{
  $heading: boolean;
}>`
  font-size: ${({ $heading }) => ($heading ? "14px" : "13px")};
  ${({ $heading }) => $heading && "font-weight: 600;"}
  color: ${({ theme, $heading }) =>
    $heading ? theme.colors.text : theme.colors.textMuted};
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: ${({ theme }) => theme.space.sm};
  max-width: 100%;
  background: transparent;
  padding: 3px 10px 3px 4px;
  margin-left: -4px;
  border-radius: 999px;
  cursor: pointer;
  text-align: left;
  overflow-wrap: anywhere;
  ${eased}

  &:hover {
    color: ${({ theme }) => theme.colors.text};
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

export function CompanyLink({
  company,
  chipSize = 18,
  heading = false,
}: {
  // `logoUrl` as companyLogoUrl resolves it: "" means "nothing to try".
  company: { id: string; name: string; logoUrl: string };
  chipSize?: number;
  heading?: boolean;
}) {
  return (
    <LinkButton
      $heading={heading}
      {...panelLink({ mode: "company-context", companyId: company.id })}
      aria-label={`View ${company.name}`}
    >
      <CompanyLogoChip
        logoUrl={company.logoUrl}
        name={company.name}
        size={chipSize}
      />
      {company.name}
    </LinkButton>
  );
}
