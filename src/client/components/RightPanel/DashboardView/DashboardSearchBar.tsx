import styled from "styled-components";

import { IconButton } from "@/client/components/ui/Button";
import { TextInput } from "@/client/components/ui/Field";

const SearchBar = styled.div`
  position: relative;
  margin-bottom: ${({ theme }) => theme.space.lg};
`;

const SearchInput = styled(TextInput)`
  width: 100%;
  padding: 10px 40px;
  font-size: 14px;
`;

const SearchIcon = styled.svg`
  position: absolute;
  left: 15px;
  top: 50%;
  transform: translateY(-50%);
  width: 14px;
  height: 14px;
  color: ${({ theme }) => theme.colors.textSubtle};
  pointer-events: none;
`;

/* The centering is a translate, leaving transform to IconButton's press. */
const ClearButton = styled(IconButton).attrs({ $size: 26 })`
  position: absolute;
  right: 8px;
  top: 50%;
  translate: 0 -50%;
  font-size: 17px;
`;

// Escape and the × button both clear the query.
export function DashboardSearchBar({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (query: string) => void;
}) {
  return (
    <SearchBar>
      <SearchIcon viewBox="0 0 16 16" aria-hidden>
        <path
          d="M7 1.5a5.5 5.5 0 1 0 3.4 9.83l3.13 3.14a.75.75 0 1 0 1.06-1.06l-3.14-3.13A5.5 5.5 0 0 0 7 1.5Zm-4 5.5a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z"
          fill="currentColor"
        />
      </SearchIcon>
      <SearchInput
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onQueryChange("");
        }}
        placeholder="Search companies & jobs…"
        aria-label="Search companies and jobs"
        autoComplete="off"
        spellCheck={false}
      />
      {query && (
        <ClearButton
          type="button"
          onClick={() => onQueryChange("")}
          aria-label="Clear search"
        >
          ×
        </ClearButton>
      )}
    </SearchBar>
  );
}
