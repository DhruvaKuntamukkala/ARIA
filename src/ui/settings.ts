
/**
 * ARIA Settings UI Helper
 */

export class SettingsUI {
    private overlay: HTMLElement;
    private isOpen = false;

    constructor(overlayId: string) {
        this.overlay = document.getElementById(overlayId) as HTMLElement;
        this.setupListeners();
    }

    private setupListeners() {
        const closeBtn = this.overlay.querySelector('.settings-close');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => this.toggle(false));
        }

        // Close on clicking overlay background
        this.overlay.addEventListener('click', (e) => {
            if (e.target === this.overlay) {
                this.toggle(false);
            }
        });
    }

    toggle(force?: boolean) {
        this.isOpen = force !== undefined ? force : !this.isOpen;
        this.overlay.style.display = this.isOpen ? 'flex' : 'none';
        if (this.isOpen) {
            this.overlay.classList.add('animate-in');
        }
    }
}
