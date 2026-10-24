# GitHub trending from the Search API and star snapshots, not the Trending page

github.com/trending has no API, and GitHub's acceptable-use policy allows scraped data only for research or archiving. So Lexer never scrapes it. Each run, Lexer queries the GitHub Search API for repos created in the last 7 days sorted by stars, also checks repos mentioned in Items from other Sources, and saves star counts. The change in stars between runs is the repo's velocity, which feeds the Hot score. This also catches older repos that suddenly go viral, as long as another Source mentions them.
