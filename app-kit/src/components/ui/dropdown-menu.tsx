import * as React from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight, Circle } from 'lucide-react';

import { cn, usePointerCloseFocus } from '../../lib/utils';
import { Text } from './text';

const ModalMenuOpenContext = React.createContext(false);

/**
 * Makes the page outside `target` inert and returns the undo. A modal menu
 * already hides that page from assistive technology (Radix `hideOthers`) and
 * keeps focus inside itself; inert makes the hidden controls unfocusable too.
 * Live regions stay as they are, as they do under `hideOthers`.
 */
function inertOutside(target: Element) {
  const changed: Element[] = [];
  for (
    let node = target;
    node.parentElement && node !== node.ownerDocument.body;
    node = node.parentElement
  ) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (
        sibling === node ||
        sibling.hasAttribute('inert') ||
        sibling.matches('[aria-live], script')
      )
        continue;
      sibling.setAttribute('inert', '');
      changed.push(sibling);
    }
  }
  return () => {
    for (const element of changed) element.removeAttribute('inert');
  };
}

const DropdownMenu = ({
  open: controlledOpen,
  defaultOpen = false,
  modal = true,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) => {
  const [uncontrolledOpen, setOpen] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  return (
    <ModalMenuOpenContext.Provider value={modal && open}>
      <DropdownMenuPrimitive.Root
        {...props}
        modal={modal}
        open={open}
        onOpenChange={(nextOpen) => {
          if (controlledOpen === undefined) setOpen(nextOpen);
          props.onOpenChange?.(nextOpen);
        }}
      />
    </ModalMenuOpenContext.Provider>
  );
};

const DropdownMenuTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Trigger>
>(({ tabIndex, ...props }, ref) => {
  const modalOpen = React.useContext(ModalMenuOpenContext);
  return (
    <DropdownMenuPrimitive.Trigger
      {...props}
      ref={ref}
      // Radix hides the trigger from AT while its modal menu traps focus.
      // Keep the sequential tab order consistent with that hidden state.
      tabIndex={modalOpen ? -1 : tabIndex}
    />
  );
});
DropdownMenuTrigger.displayName = DropdownMenuPrimitive.Trigger.displayName;

const DropdownMenuGroup = DropdownMenuPrimitive.Group;

const DropdownMenuPortal = DropdownMenuPrimitive.Portal;

const DropdownMenuSub = DropdownMenuPrimitive.Sub;

const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

const DropdownMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger> & {
    inset?: boolean;
  }
>(({ className, inset, children, ...props }, ref) => (
  <DropdownMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(
      'flex cursor-default gap-inline select-none items-center rounded-sm px-inline py-1.5 text-sm outline-none focus:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus:forced-selected data-[state=open]:bg-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
      inset && 'pl-section',
      className,
    )}
    {...props}
  >
    {children}
    <ChevronRight className="ml-auto" />
  </DropdownMenuPrimitive.SubTrigger>
));
DropdownMenuSubTrigger.displayName =
  DropdownMenuPrimitive.SubTrigger.displayName;

const DropdownMenuSubContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.SubContent
    ref={ref}
    className={cn(
      'z-50 min-w-[8rem] overflow-hidden rounded-md border bg-popover p-1 text-foreground shadow-lg outline-none duration-fast ease-enter data-[state=closed]:ease-exit data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
      className,
    )}
    {...props}
  />
));
DropdownMenuSubContent.displayName =
  DropdownMenuPrimitive.SubContent.displayName;

const DropdownMenuContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content> & {
    onOpenAutoFocus?: (event: Event) => void;
  }
>(
  (
    {
      className,
      sideOffset = 4,
      onOpenAutoFocus,
      onPointerDownCapture,
      onPointerUpCapture,
      onClickCapture,
      onKeyDownCapture,
      onEscapeKeyDown,
      onPointerDownOutside,
      onCloseAutoFocus,
      ...props
    },
    ref,
  ) => {
    const pointerCloseFocus = usePointerCloseFocus({
      onPointerDownCapture,
      onPointerUpCapture,
      onClickCapture,
      onKeyDownCapture,
      onEscapeKeyDown,
      onPointerDownOutside,
      onCloseAutoFocus,
    });
    const modalOpen = React.useContext(ModalMenuOpenContext);
    const [content, setContent] = React.useState<HTMLDivElement | null>(null);
    const setRefs = React.useCallback(
      (node: HTMLDivElement | null) => {
        setContent(node);
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );
    React.useEffect(
      () => (modalOpen && content ? inertOutside(content) : undefined),
      [modalOpen, content],
    );

    return (
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          ref={setRefs}
          sideOffset={sideOffset}
          className={cn(
            'z-50 min-w-[8rem] overflow-hidden rounded-md border bg-popover p-1 text-foreground shadow-md outline-none duration-fast ease-enter data-[state=closed]:ease-exit data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
            className,
          )}
          {...pointerCloseFocus}
          {...props}
          {...(onOpenAutoFocus ? { onOpenAutoFocus } : {})}
        />
      </DropdownMenuPrimitive.Portal>
    );
  },
);
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName;

const DropdownMenuItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
    inset?: boolean;
    unstyled?: boolean;
  }
>(({ className, inset, unstyled = false, ...props }, ref) => (
  <DropdownMenuPrimitive.Item
    ref={ref}
    className={cn(
      unstyled
        ? 'data-[disabled]:pointer-events-none data-[disabled]:opacity-50'
        : 'relative flex cursor-default select-none items-center gap-inline rounded-sm px-inline py-1.5 text-sm text-sidebar-foreground outline-none transition-colors duration-fast ease-move focus:bg-accent focus:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus:forced-selected data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
      !unstyled && inset && 'pl-section',
      className,
    )}
    {...props}
  />
));
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName;

const DropdownMenuCheckboxItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem>
>(({ className, children, checked, ...props }, ref) => (
  <DropdownMenuPrimitive.CheckboxItem
    ref={ref}
    className={cn(
      'relative flex cursor-default select-none items-center rounded-sm py-1.5 pl-section pr-inline text-sm outline-none transition-colors focus:bg-accent focus:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus:forced-selected data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
      className,
    )}
    checked={checked}
    {...props}
  >
    <span className="absolute left-inline flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-input bg-background text-current">
      <DropdownMenuPrimitive.ItemIndicator>
        <Check className="h-3 w-3" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.CheckboxItem>
));
DropdownMenuCheckboxItem.displayName =
  DropdownMenuPrimitive.CheckboxItem.displayName;

const DropdownMenuRadioItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>
>(({ className, children, ...props }, ref) => (
  <DropdownMenuPrimitive.RadioItem
    ref={ref}
    className={cn(
      'relative flex cursor-default select-none items-center rounded-sm py-1.5 pl-section pr-inline text-sm outline-none transition-colors focus:bg-accent focus:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus:forced-selected data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
      className,
    )}
    {...props}
  >
    <span className="absolute left-inline flex h-3.5 w-3.5 items-center justify-center">
      <DropdownMenuPrimitive.ItemIndicator>
        <Circle className="h-2 w-2 fill-current" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.RadioItem>
));
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName;

const DropdownMenuLabel = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label> & {
    inset?: boolean;
  }
>(({ className, inset, ...props }, ref) => (
  <Text
    asChild
    size="sm"
    weight="semibold"
    className={cn('px-inline py-1.5', inset && 'pl-section', className)}
  >
    <DropdownMenuPrimitive.Label ref={ref} {...props} />
  </Text>
));
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName;

const DropdownMenuSeparator = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Separator
    ref={ref}
    className={cn('-mx-1 my-1 h-px bg-muted', className)}
    {...props}
  />
));
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName;

const DropdownMenuShortcut = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) => {
  return (
    <Text
      as="span"
      size="xs"
      variant="muted"
      className={cn('ml-auto tracking-widest', className)}
      {...props}
    />
  );
};
DropdownMenuShortcut.displayName = 'DropdownMenuShortcut';

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
};
