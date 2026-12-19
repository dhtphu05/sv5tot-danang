import type { WhiteBirdApplication } from '../../components/white-bird/whiteBirdTypes';
import { apiRequest, BackendApiError } from '../../shared/api/httpClient';
import type { CollectiveApplication } from '../../staff/collectiveTypes';
import { resolveDomainServices } from '../../entities/services/modeResolver';
import { loadRelationalCityCollectives, loadRelationalCityOpening } from '../../staff/components/review/relationalCollectiveCity';
import { isCollectiveCityEligible, isWhiteBirdCityEligible } from '../../staff/programCityEligibility';

type CityProgramReview =
  | { route: 'collective_review'; app: CollectiveApplication }
  | { route: 'white_bird_review'; app: WhiteBirdApplication };

export async function loadCityProgramReview(route: CityProgramReview['route'], id: string): Promise<CityProgramReview> {
  const encoded = encodeURIComponent(id);
  if (route === 'white_bird_review') {
    const { data } = await apiRequest<{ data: WhiteBirdApplication }>(
      `/api/v2/portal/white-bird/applications/${encoded}`
    );
    if (data?.id === id && isWhiteBirdCityEligible(data)) return { route, app: data };
  } else {
    const app = await apiRequest<{ data: CollectiveApplication }>(
      `/api/v2/portal/collective/applications/${encoded}`
    ).then(({ data }) => data, (error: unknown) => {
      if (!(error instanceof BackendApiError) || error.status !== 404) throw error;
      return loadRelationalCityOpening(id);
    });
    if (app?.id === id && isCollectiveCityEligible(app)) return { route, app };
  }
  throw new Error('Hồ sơ chưa được chuyển đến Thành phố.');
}

export async function loadCollectiveReviewQueue(includeRelational: boolean): Promise<CollectiveApplication[] | null> {
  const [portal, relational] = await Promise.allSettled([
    resolveDomainServices().collective.listApplications(),
    includeRelational ? loadRelationalCityCollectives() : Promise.resolve([]),
  ]);
  if (portal.status === 'rejected' && relational.status === 'rejected') return null;
  return [
    ...(portal.status === 'fulfilled' ? portal.value : []),
    ...(relational.status === 'fulfilled' ? relational.value : []),
  ];
}
