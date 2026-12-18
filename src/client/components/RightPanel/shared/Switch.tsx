import styled from "styled-components";

import { tint } from "@/shared/theme";

// The panel's on/off control: a pill holding a sliding track plus its label.
// The label names what the switch controls and stays the same in both states;
// the track position and accent-vs-muted color are what show whether it's on.

const SwitchButton = styled.button<{ $on: boolean }>`
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 500;
  padding: 3px 10px 3px 4px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  background: ${({ theme, $on }) =>
    $on ? tint(theme.colors.accent, 12) : "transparent"};
  color: ${({ theme, $on }) =>
    $on ? theme.colors.accent : theme.colors.textMuted};
  transition:
    background-color ${({ theme }) => theme.motion.fast},
    color ${({ theme }) => theme.motion.fast};

  &:hover:not(:disabled) {
    background: ${({ theme, $on }) =>
      $on ? tint(theme.colors.accent, 18) : theme.colors.bgHover};
  }
  &:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
`;

const SwitchTrack = styled.span<{ $on: boolean }>`
  position: relative;
  display: inline-block;
  width: 26px;
  height: 16px;
  flex-shrink: 0;
  border-radius: 999px;
  background: ${({ theme, $on }) =>
    $on ? theme.colors.accent : theme.colors.borderStrong};
  transition: background-color ${({ theme }) => theme.motion.base};
`;

const SwitchKnob = styled.span<{ $on: boolean }>`
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
  transform: translateX(${({ $on }) => ($on ? "10px" : "0")});
  transition: transform ${({ theme }) => theme.motion.spring};
`;

export function Switch({
  on,
  label,
  title,
  disabled,
  onChange,
}: {
  on: boolean;
  label: string;
  title?: string;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <SwitchButton
      type="button"
      $on={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      title={title}
      aria-pressed={on}
    >
      <SwitchTrack $on={on}>
        <SwitchKnob $on={on} />
      </SwitchTrack>
      {label}
    </SwitchButton>
  );
}
