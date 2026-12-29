import { useQuery } from "@tanstack/react-query";

import { isUpdateAvailable } from "@norish/shared/lib/version";

import { useTRPC } from "../trpc";

/** The app's version against the newest release tag, which the server reads. */
export function useVersionQuery(currentVersion: string) {
  const trpc = useTRPC();
  const { data: latestVersion, isLoading } = useQuery({
    ...trpc.config.latestVersion.queryOptions(),
    select: (result) => result.version,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });

  const updateAvailable = isUpdateAvailable(currentVersion, latestVersion ?? null);

  return {
    currentVersion,
    latestVersion: latestVersion ?? null,
    updateAvailable,
    releaseUrl: latestVersion
      ? `https://github.com/norish-recipes/norish/releases/tag/v${latestVersion}`
      : null,
    isLoading,
  };
}
