// O que este projeto usa de um módulo da operação que não faz parte deste portfólio.
//
// ANUNCIANTES vem do robô de ADS do Mercado Livre: o advertiser_id de cada conta na API de Product Ads
// (/marketplace/advertising/MLB/advertisers/{id}/...). Os ids reais ficam fora do código, no ambiente.
export const ANUNCIANTES: Record<string, number> = {
  A: Number(process.env.ML_ANUNCIANTE_A ?? 0),
  B: Number(process.env.ML_ANUNCIANTE_B ?? 0),
};
