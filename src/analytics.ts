import { HistoricalPost, AnalyticsSummary } from './types';

export class Analytics {
    public calculateAnalytics(history: HistoricalPost[]): AnalyticsSummary {
        const totalPosts = history.length;
        let successfulShares = 0;
        let failedShares = 0;
        let linkedinShares = 0;
        let telegramShares = 0;
        let xShares = 0;

        let discordShares = 0;

        let blueskyShares = 0;
        let mastodonShares = 0;
        let devtoShares = 0;
        let youtubeShares = 0;


        for (const post of history) {
            for (const share of post.shares) {
                switch (share.platform) {
                    case 'linkedin': linkedinShares++; break;
                    case 'telegram': telegramShares++; break;
                    case 'x': xShares++; break;

                    case 'discord': discordShares++; break;

                    case 'bluesky': blueskyShares++; break;
                    case 'mastodon': mastodonShares++; break;
                    case 'devto': devtoShares++; break;
                    case 'youtube': youtubeShares++; break;

                }

                if (share.success) {
                    successfulShares++;
                } else {
                    failedShares++;
                }
            }
        }

        const totalShares = successfulShares + failedShares;
        const successRate = totalShares > 0 ? Math.round((successfulShares / totalShares) * 100) : 0;

        return {
            totalPosts,
            successfulShares,
            failedShares,
            linkedinShares,
            telegramShares,
            xShares,

            discordShares,

            blueskyShares,
            mastodonShares,
            devtoShares,
            youtubeShares,

            successRate
        };
    }
}
