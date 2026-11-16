import type { CSSProperties, ReactNode } from 'react';
import { Button, type ButtonProps } from 'antd';

export type ActionButtonSize = 'small' | 'medium' | 'large';
export type ActionButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'text';

export interface ActionButtonProps extends Omit<ButtonProps, 'size' | 'type' | 'variant'> {
  size?: ActionButtonSize;
  variant?: ActionButtonVariant;
  icon?: ReactNode;
  style?: CSSProperties;
  hoverAnimation?: boolean;
}

export function ActionButton({
  size = 'medium',
  variant = 'primary',
  style,
  className,
  hoverAnimation = true,
  ...props
}: ActionButtonProps) {
  const sizes = { small: 'small', medium: 'middle', large: 'large' } as const;
  const heights = {
    small: 'var(--control-height-sm)',
    medium: 'var(--control-height-base)',
    large: 'var(--control-height-lg)',
  };
  return (
    <Button
      {...props}
      size={sizes[size]}
      type={
        variant === 'primary' || variant === 'danger'
          ? 'primary'
          : variant === 'text'
            ? 'text'
            : 'default'
      }
      danger={variant === 'danger' || props.danger}
      className={[hoverAnimation && 'action-button-animated', className].filter(Boolean).join(' ')}
      style={{ height: heights[size], fontWeight: 500, ...style }}
    />
  );
}

export default ActionButton;
