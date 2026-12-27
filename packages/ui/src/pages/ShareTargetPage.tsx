import { PWA_SHARE_TARGET_HANDOFF_PARAM } from '@kinloom/core';
import type React from 'react';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { type ConsumeShareIntakeResult, consumeShareIntakePayload } from '../browser/shareIntakeStore.js';
import { lazyImport } from '../components/lazyImport.js';
import { ShareTargetIntakeModal } from '../components/share/ShareTargetIntakeModal.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useKinloomPlugins } from '../plugins/PluginContext.js';
import { IndexPage } from './IndexPage.js';

const LazyMediaUploaderModal = lazyImport(async () => {
  const module = await import('../components/wiki/MediaUploaderModal.js');
  return { default: module.MediaUploaderModal };
});

const LazySignInModal = lazyImport(async () => {
  const module = await import('../components/wiki/SignInModal.js');
  return { default: module.SignInModal };
});

export interface SharedMediaRouteState {
  readonly sharedMedia?: {
    readonly file: File | null;
    readonly caption: string;
  };
}

function stripHandoffQueryParam(search: string): string {
  const params = new URLSearchParams(search);
  if (!params.has(PWA_SHARE_TARGET_HANDOFF_PARAM)) {
    return search;
  }
  params.delete(PWA_SHARE_TARGET_HANDOFF_PARAM);
  const next = params.toString();
  return next ? `?${next}` : '';
}

export const ShareTargetPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { siteConfig, session, capabilities, authProviders, dataSource } = useArchiveData();
  const { routes: pluginRoutes } = useKinloomPlugins();

  const [loading, setLoading] = useState(true);
  const [intakeResult, setIntakeResult] = useState<ConsumeShareIntakeResult | null>(null);
  const [uploaderState, setUploaderState] = useState<{
    readonly open: boolean;
    readonly file: File | null;
    readonly caption: string;
  }>({ open: false, file: null, caption: '' });
  const [signInOpen, setSignInOpen] = useState(false);

  const [initialHandoff] = useState(() => ({
    token: new URLSearchParams(location.search).get(PWA_SHARE_TARGET_HANDOFF_PARAM),
    pathname: location.pathname,
    search: location.search,
    hash: location.hash,
    maxUploadBytes: siteConfig.wiki?.maxUploadBytes,
  }));
  const consumedRef = useRef(false);

  useEffect(() => {
    const { token, pathname, search, hash, maxUploadBytes } = initialHandoff;
    if (token !== null) {
      const strippedSearch = stripHandoffQueryParam(search);
      if (strippedSearch !== search) {
        navigate(
          {
            pathname,
            search: strippedSearch,
            hash,
          },
          { replace: true }
        );
      }
    }

    if (consumedRef.current) {
      return undefined;
    }
    consumedRef.current = true;

    let unmounted = false;
    void consumeShareIntakePayload(token, {
      maxUploadBytes,
    }).then((result) => {
      if (unmounted) {
        return;
      }
      setIntakeResult(result);
      setLoading(false);
    });

    return (): void => {
      unmounted = true;
    };
  }, [initialHandoff, navigate]);

  const recipesRoute = useMemo(
    () =>
      pluginRoutes.find(
        (route) =>
          !route.path.includes(':') && (route.pluginId === 'kinloom-recipes-ui' || route.path === '/recipes')
      ),
    [pluginRoutes]
  );

  const isSignedInMember = Boolean(session?.authenticated && session.principal_kind === 'user');
  const supportsAuth = Boolean(
    dataSource.requestMagicLink || authProviders.google || authProviders.magicLink
  );
  const canUploadArchive = Boolean(capabilities.canUploadMedia || capabilities.canEdit);
  const needsSignIn = !isSignedInMember && !canUploadArchive && supportsAuth;
  const canAddRecipe = Boolean(recipesRoute);

  const handleCloseToHome = (): void => {
    navigate('/', { replace: true });
  };

  const handleUploadToArchive = (file: File | null, caption: string): void => {
    setUploaderState({
      open: true,
      file,
      caption,
    });
  };

  const handleAddToRecipe = (file: File | null, caption: string): void => {
    const targetPath = recipesRoute?.path ?? '/recipes';
    const nextState: SharedMediaRouteState = {
      sharedMedia: {
        file,
        caption,
      },
    };
    navigate(targetPath, { replace: true, state: nextState });
  };

  return (
    <>
      <IndexPage />

      <ShareTargetIntakeModal
        open={!uploaderState.open && !signInOpen}
        intakeResult={intakeResult}
        loading={loading}
        canUploadArchive={canUploadArchive || !needsSignIn}
        canAddRecipe={canAddRecipe}
        needsSignIn={needsSignIn}
        onClose={handleCloseToHome}
        onRequestSignIn={needsSignIn ? () => setSignInOpen(true) : undefined}
        onUploadToArchive={handleUploadToArchive}
        onAddToRecipe={handleAddToRecipe}
      />

      <Suspense fallback={null}>
        {uploaderState.open && (
          <LazyMediaUploaderModal
            open={true}
            initialFile={uploaderState.file}
            initialCaption={uploaderState.caption}
            onClose={handleCloseToHome}
            onUploaded={handleCloseToHome}
          />
        )}
        {signInOpen && (
          <LazySignInModal
            open={true}
            onClose={() => {
              setSignInOpen(false);
            }}
          />
        )}
      </Suspense>
    </>
  );
};
