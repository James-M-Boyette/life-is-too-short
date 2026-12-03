import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideTablerIconConfig } from '@tabler/icons-angular';
import { providePrimeNG } from 'primeng/config';
// import Aura from '@primeuix/themes/aura';
// import Material from '@primeuix/themes/material';
// import Lara from '@primeuix/themes/lara';
// import Nora from '@primeuix/themes/nora';
import MyPreset from 'src/assets/primeng-style-preset';
import { provideRouter, withComponentInputBinding } from '@angular/router';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
    providers: [
        provideTablerIconConfig({ size: 20, stroke: 1.75 }),
        provideBrowserGlobalErrorListeners(),
        provideRouter(routes, withComponentInputBinding()),
        providePrimeNG({
            theme: {
                preset: MyPreset,
                options: { darkModeSelector: '.app-dark' },
            },
        }),
    ],
};
