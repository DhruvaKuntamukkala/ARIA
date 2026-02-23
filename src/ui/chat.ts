
/**
 * ARIA Chat UI Helper
 */

export interface ChatMessage {
    id: string;
    role: 'user' | 'agent' | 'system';
    content: string;
    type?: 'text' | 'steps' | 'stream' | 'error';
    timestamp: number;
    steps?: any[];
}

export function createChatMessage(role: 'user' | 'agent' | 'system', content: string, type: ChatMessage['type'] = 'text'): ChatMessage {
    return {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role,
        content,
        type,
        timestamp: Date.now()
    };
}

export class ChatUI {
    private container: HTMLElement;
    private history: ChatMessage[] = [];

    constructor(containerId: string) {
        this.container = document.getElementById(containerId) as HTMLElement;
    }

    appendMessage(msg: ChatMessage) {
        this.history.push(msg);
        const bubble = this.renderBubble(msg);
        this.container.appendChild(bubble);
        this.scrollToBottom();
        return bubble;
    }

    updateLastMessage(content: string, type?: ChatMessage['type']) {
        if (this.history.length === 0) return;
        const last = this.history[this.history.length - 1];

        if (type === 'stream') {
            last.content += content;
        } else if (type === 'text' && last.type === 'text' && last.role === 'agent') {
            last.content += '\n' + content;
        } else {
            last.content = content;
        }

        if (type) last.type = type;

        const lastEl = this.container.lastElementChild as HTMLElement;
        if (lastEl && lastEl.dataset.id === last.id) {
            const contentEl = lastEl.querySelector('.msg-content');
            if (contentEl) {
                contentEl.innerHTML = this.formatContent(last.content);
            }
        }
        this.scrollToBottom();
    }

    private renderBubble(msg: ChatMessage): HTMLElement {
        const div = document.createElement('div');
        div.className = `chat-msg ${msg.role} animate-in`;
        div.dataset.id = msg.id;

        const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        div.innerHTML = `
            <div class="msg-header">
                <span class="msg-role">${msg.role === 'user' ? 'You' : 'ARIA'}</span>
                <span class="msg-time">${time}</span>
            </div>
            <div class="msg-content ${msg.type || ''}">
                ${this.formatContent(msg.content)}
            </div>
        `;

        return div;
    }

    private formatContent(content: string): string {
        // Simple markdown-ish formatting
        return content
            .replace(/\n/g, '<br>')
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            .replace(/`(.*?)`/g, '<code>$1</code>');
    }

    private scrollToBottom() {
        this.container.scrollTop = this.container.scrollHeight;
    }

    clear() {
        this.history = [];
        this.container.innerHTML = '';
    }
}
