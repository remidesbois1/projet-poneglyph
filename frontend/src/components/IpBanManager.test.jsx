import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { banIp, getBannedIps } from '@/lib/api';
import IpBanManager from './IpBanManager';

vi.mock('@/lib/api', () => ({ getBannedIps: vi.fn(), banIp: vi.fn(), unbanIp: vi.fn() }));

describe('IpBanManager', () => {
    beforeEach(() => vi.clearAllMocks());

    it('reloads the list after a ban', async () => {
        getBannedIps
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [{ ip: '203.0.113.7', reason: 'Abus', created_at: null }] });
        banIp.mockResolvedValue({ data: {} });
        render(<IpBanManager />);
        expect(await screen.findByText('Aucune IP bannie.')).toBeInTheDocument();

        fireEvent.change(screen.getByPlaceholderText(/Adresse IP/), { target: { value: ' 203.0.113.7 ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Bannir' }));

        expect(await screen.findByText('Abus')).toBeInTheDocument();
        expect(banIp).toHaveBeenCalledWith('203.0.113.7', 'Banni manuellement');
    });

    it('reports a failed load', async () => {
        getBannedIps.mockRejectedValue(new Error('offline'));
        render(<IpBanManager />);

        expect(await screen.findByText('Erreur lors du chargement des IPs bannies.')).toBeInTheDocument();
    });
});
