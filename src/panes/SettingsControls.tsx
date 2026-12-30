/** The rows Settings is made of. */

import { useId, type ReactNode } from "react";

interface SettingProps {
  title: string;
  /** What it does, in a sentence. Not what it is made of. */
  what?: ReactNode;
  /** The control. Gets the id its label points at. */
  children: (id: string) => ReactNode;
}

export function Setting({ title, what, children }: SettingProps) {
  const id = useId();
  return (
    <div className="setting">
      <div className="setting-text">
        <label className="setting-title" htmlFor={id}>
          {title}
        </label>
        {what && <p className="setting-what">{what}</p>}
      </div>
      <div className="setting-control">{children(id)}</div>
    </div>
  );
}

interface SwitchProps {
  id?: string;
  on: boolean;
  onChange: (on: boolean) => void;
  label?: string;
}

export function Switch({ id, on, onChange, label }: SwitchProps) {
  return (
    <button
      type="button"
      id={id}
      className="switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
    />
  );
}

interface SwitchSettingProps extends Omit<SettingProps, "children"> {
  on: boolean;
  onChange: (on: boolean) => void;
}

export const SwitchSetting = ({ on, onChange, ...text }: SwitchSettingProps) => (
  <Setting {...text}>{(id) => <Switch id={id} on={on} onChange={onChange} />}</Setting>
);
