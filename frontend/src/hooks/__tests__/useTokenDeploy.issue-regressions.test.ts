import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useTokenDeploy } from '../useTokenDeploy';
import { IPFSService } from '../../services/IPFSService';
import { StellarService } from '../../services/stellar.service';
import { TransactionHistoryStorage } from '../../services/TransactionHistoryStorage';
import { DeploymentRecoveryStorage, type DeploymentCheckpoint } from '../../services/DeploymentRecoveryStorage';
import { analytics } from '../../services/analytics';
import { ErrorCode } from '../../types';

vi.mock('../../services/IPFSService');
vi.mock('../../services/stellar.service');
vi.mock('../../services/analytics');
vi.mock('../useAnalytics', () => ({
  useAnalytics: () => ({
    trackTokenDeployed: vi.fn(),
    trackTokenDeployFailed: vi.fn(),
  }),
}));
vi.mock('../useTransactionMonitor', () => ({
  useTransactionMonitor: () => ({
    status: 'idle',
    progress: undefined,
    startMonitoring: vi.fn(),
    stopMonitoring: vi.fn(),
  }),
}));
vi.mock('../../services/deploymentStatusApi', () => ({
  getConfirmationStep: vi.fn(),
  getDeploymentStatus: vi.fn(),
}));

const walletAddress = 'GABCDEF1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF12';
const tokenAddress = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const baseParams = {
  name: 'Regression Token',
  symbol: 'RGT',
  decimals: 7,
  initialSupply: '1000000',
  adminWallet: walletAddress,
};
const deploymentResult = {
  tokenAddress,
  transactionHash: 'regression-transaction-hash',
};
const wallet = { connected: true, address: walletAddress, network: 'testnet' as const };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(analytics.track).mockImplementation(() => {});
  vi.mocked(StellarService.prototype.isPaused).mockResolvedValue(false);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
});

describe('useTokenDeploy issue regressions', () => {
  it('2494: keeps an IPFS upload failure separate from contract submission', async () => {
    vi.mocked(IPFSService.prototype.uploadMetadata).mockRejectedValue(new Error('IPFS gateway unavailable'));
    const { result } = renderHook(() => useTokenDeploy(wallet));
    const params = {
      ...baseParams,
      metadata: {
        image: new File(['image'], 'token.png', { type: 'image/png' }),
        description: 'Regression metadata',
      },
    };

    await act(async () => {
      await expect(result.current.deploy(params)).rejects.toMatchObject({
        code: ErrorCode.IPFS_UPLOAD_FAILED,
      });
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error?.code).toBe(ErrorCode.IPFS_UPLOAD_FAILED);
    expect(StellarService.prototype.deployToken).not.toHaveBeenCalled();
  });

  it('2495: ignores a deployment completion after the form is reset', async () => {
    let resolveDeployment!: (value: typeof deploymentResult) => void;
    vi.mocked(StellarService.prototype.deployToken).mockReturnValue(
      new Promise(resolve => {
        resolveDeployment = resolve;
      }),
    );
    const { result } = renderHook(() => useTokenDeploy(wallet));

    act(() => {
      void result.current.deploy(baseParams).catch(() => {});
    });
    await vi.waitFor(() => expect(StellarService.prototype.deployToken).toHaveBeenCalled());

    act(() => result.current.reset());
    expect(result.current.status).toBe('idle');

    await act(async () => {
      resolveDeployment(deploymentResult);
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.txHash).toBeNull();
  });

  it('2496: does not expose a recovered checkpoint with an unsupported deployment step', () => {
    const malformedCheckpoint = {
      step: 'unknown_step',
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      formData: baseParams,
      network: 'testnet',
      walletAddress,
    } as unknown as DeploymentCheckpoint;
    DeploymentRecoveryStorage.saveCheckpoint(malformedCheckpoint);

    expect(DeploymentRecoveryStorage.getStaleCheckpoint()).toBeNull();
  });

  it('2493: retains the uploaded metadata URI in deployment history after reload', async () => {
    const metadataUri = 'ipfs://QmRegressionMetadata';
    vi.mocked(IPFSService.prototype.uploadMetadata).mockResolvedValue(metadataUri);
    vi.mocked(StellarService.prototype.deployToken).mockResolvedValue(deploymentResult);
    const { result } = renderHook(() => useTokenDeploy(wallet));

    await act(async () => {
      await result.current.deploy({
        ...baseParams,
        metadata: {
          image: new File(['image'], 'token.png', { type: 'image/png' }),
          description: 'Metadata that must survive a reload',
        },
      });
    });

    const reloadedHistory = TransactionHistoryStorage.createInstance().getTokens(walletAddress);
    expect(reloadedHistory).toHaveLength(1);
    expect(reloadedHistory[0].metadataUri).toBe(metadataUri);
  });
});
