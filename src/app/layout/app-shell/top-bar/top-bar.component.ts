import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { IconMenu2, IconPlus, TablerIconComponent } from '@tabler/icons-angular';

@Component({
    selector: 'app-top-bar',
    standalone: true,
    imports: [TablerIconComponent],
    templateUrl: './top-bar.component.html',
    styleUrl: './top-bar.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TopBarComponent {
    readonly navigationOpen = input(false);

    readonly showNavigation = output<void>();
    readonly createTask = output<void>();
    protected readonly icons = { menu2: IconMenu2, plus: IconPlus };
}
