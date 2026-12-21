import {
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    ElementRef,
    inject,
    input,
    output,
    signal,
    viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';

import {
    IconChevronDown,
    IconChevronUp,
    IconLogout,
    IconPalette,
    IconSettings,
    IconUser,
    TablerIconComponent,
} from '@tabler/icons-angular';
import { Popover, PopoverModule } from 'primeng/popover';
import { FocusTrapModule } from 'primeng/focustrap';
import { PALETTE_OPTIONS, type PaletteId } from '@/shared/theme/theme-palette';
import { ThemePaletteService } from '@/shared/theme/theme-palette.service';
import { accountIdentity, type AccountUser } from './account-identity';

@Component({
    selector: 'app-account-controls',
    standalone: true,
    imports: [TablerIconComponent, PopoverModule, FocusTrapModule],
    templateUrl: './account-controls.component.html',
    styleUrl: './account-controls.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccountControlsComponent {
    protected readonly paletteService = inject(ThemePaletteService);
    private readonly document = inject(DOCUMENT);

    readonly user = input<AccountUser | null>(null);
    readonly available = input(true);
    readonly mobile = input(false);
    readonly pending = input(false);
    readonly error = input<string | null>(null);

    readonly signOut = output<void>();
    readonly settingsRequested = output<void>();

    private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
    private readonly popover = viewChild<Popover>('accountPopover');
    private readonly appearanceButton =
        viewChild<ElementRef<HTMLButtonElement>>('appearanceButton');

    protected readonly paletteOptions = PALETTE_OPTIONS;
    protected readonly appearanceOpen = signal(false);
    protected readonly menuOpen = signal(false);
    protected readonly overlayParent = signal<HTMLElement | 'body'>('body');
    private restoreOnHide = true;

    protected readonly identity = computed(() => accountIdentity(this.user()));

    protected readonly icons = {
        user: IconUser,
        chevronDown: IconChevronDown,
        palette: IconPalette,
        settings: IconSettings,
        chevronUp: IconChevronUp,
        logout: IconLogout,
    };

    constructor() {
        let previousMobile = this.mobile();
        let previousOwner = this.user()?.id;
        effect(() => {
            const mobile = this.mobile();
            const owner = this.user()?.id;
            if (!this.available() || mobile !== previousMobile || owner !== previousOwner)
                this.dismiss(false);
            previousMobile = mobile;
            previousOwner = owner;
        });
    }

    protected toggle(event: Event): void {
        event.stopPropagation();
        if (this.popover()?.overlayVisible) {
            this.dismiss();
            return;
        }
        this.restoreOnHide = true;
        // Attach outside the scrolling content but within the drawer's stacking/focus context.
        this.overlayParent.set(
            this.trigger().nativeElement.closest<HTMLElement>('.p-drawer') ?? 'body',
        );
        this.menuOpen.set(true);
        this.popover()?.show(event, this.trigger().nativeElement);
    }

    protected shown(): void {
        this.appearanceButton()?.nativeElement.focus();
    }

    protected hidden(): void {
        this.menuOpen.set(false);
        this.appearanceOpen.set(false);
        const focused = this.document.activeElement;
        if (
            this.restoreOnHide &&
            (focused === this.document.body || this.popover()?.container?.contains(focused))
        )
            this.restoreFocus();
    }

    protected escape(event: Event): void {
        if (!this.menuOpen()) return;
        // Consume Escape here so the drawer does not dismiss the same interaction.
        event.stopPropagation();
        event.preventDefault();
        this.dismiss();
    }

    protected changePalette(value: PaletteId): void {
        this.paletteService.setPalette(value);
    }
    protected requestSignOut(): void {
        if (!this.pending()) this.signOut.emit();
    }

    protected requestSettings(): void {
        this.dismiss(false);
        this.settingsRequested.emit();
    }

    dismiss(restoreFocus = true): void {
        this.restoreOnHide = restoreFocus;
        this.menuOpen.set(false);
        this.appearanceOpen.set(false);
        this.popover()?.hide();
        if (restoreFocus) this.restoreFocus();
    }

    private restoreFocus(): void {
        const button = this.trigger().nativeElement;
        if (this.available() && button.isConnected && !button.closest('[hidden], [inert]'))
            button.focus({ preventScroll: true });
    }
}
