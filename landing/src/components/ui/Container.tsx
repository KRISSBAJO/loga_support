import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface ContainerProps {
  children: ReactNode;
  className?: string;


}

export function Container({ children, className }: ContainerProps) {
  return (
    <div className={cn('landing-container', className)}>
      {children}
    </div>
  );
}
