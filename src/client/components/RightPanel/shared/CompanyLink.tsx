import styled from "styled-components";

import { useChatStore } from "@/client/chatStore";
import { eased } from "@/client/components/ui/interaction";

import { CompanyLogoChip } from "./CompanyLogoChip";

// A company named under something it owns — a role's header, a row on the role
// search's board — as a link to its page: logo chip, then the name. The
// negative left margin offsets the hover padding so the chip sits flush with
// the text above it.
const LinkButton = styled.button.attrs({ type: "button" })`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.textMuted};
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
}: {
  // `logoUrl` as companyLogoUrl resolves it: "" means "nothing to try".
  company: { id: string; name: string; logoUrl: string };
  chipSize?: number;
}) {
  const viewCompany = useChatStore((s) => s.viewCompany);
  return (
    <LinkButton
      onClick={() => void viewCompany(company.id)}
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
