using JacRed.Infrastructure.Trackers.Rutracker;
using JacRed.Models.Details;
using Xunit;

namespace JacRed.Tests.Rutracker;

public class RutrackerTopicTests
{
    const string Hash = "0123456789ABCDEF0123456789ABCDEF01234567";
    const string Link = "magnet:?xt=urn:btih:" + Hash;
    const string Anchor = "<a href=\"" + Link + "\" class=\"magnet-link\">";

    [Theory]
    [InlineData("<a class='magnet-link' rel='nofollow' href='{0}'>")]
    [InlineData("<A HREF = \"{0}\" title='x > y' CLASS = 'med magnet-link alt'>")]
    [InlineData("<a\nclass=\"magnet-link\"\n href=\"{0}\">")]
    public void ReadsOfficialAnchorRegardlessOfAttributeOrder(string tag)
    {
        var t = new TorrentDetails();
        Assert.True(RutrackerParser.ApplyTopicPageDetails(t, string.Format(tag, Link + "&amp;dn=Example")));
        Assert.Equal(Link + "&dn=Example", t.magnet);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("  ")]
    [InlineData("<div class='post_body'>No download</div>")]
    [InlineData("<script>" + Anchor + "</script>")]
    [InlineData("<textarea>" + Anchor + "</textarea>")]
    [InlineData("<title>" + Anchor + "</title>")]
    [InlineData("<template>" + Anchor + "</template>")]
    [InlineData("<!--" + Anchor + "-->")]
    [InlineData("<a class='not-magnet-link' href='" + Link + "'>")]
    [InlineData("<a data-href='" + Link + "' class='magnet-link'>")]
    [InlineData("<a href=\"magnet:?xt=urn:btih:bad\" class=\"magnet-link\">")]
    [InlineData("<a href='" + Link + "&#10;' class='magnet-link'>")]
    [InlineData("<a href='" + Link + "'><a class='magnet-link'>")]
    public void BadTopicCannotReplaceExistingDetails(string html)
    {
        var t = new TorrentDetails { magnet = "previous", createTime = DateTime.UnixEpoch };
        Assert.False(RutrackerParser.ApplyTopicPageDetails(t, html));
        Assert.Equal("previous", t.magnet);
        Assert.Equal(DateTime.UnixEpoch, t.createTime);
    }

    [Theory]
    [InlineData(Anchor + "<a class='magnet-link' href='magnet:?xt=urn:btih:1111111111111111111111111111111111111111'>", "ambiguousMagnet")]
    [InlineData(null, "emptyResponse")]
    [InlineData("  ", "emptyResponse")]
    [InlineData("<script src='/cdn-cgi/challenge-platform/orchestrate/chl_page'></script>", "challenge")]
    [InlineData("<div class='post_body'>Closed</div>", "noMagnet")]
    [InlineData("<script src='/cdn-cgi/challenge-platform/scripts/jsd/main.js'></script>", "unexpectedPage")]
    [InlineData("<html>Unavailable</html>", "unexpectedPage")]
    [InlineData("<a href='" + Link + "' class='other'>", "unrecognizedMagnet")]
    [InlineData("<a href='magnet:?xt=urn:btih:bad' class='magnet-link'>", "invalidMagnet")]
    [InlineData("<a href='" + Link + "&amp;xt=urn:btih:" + Hash + "' class='magnet-link'>", "invalidMagnet")]
    public void SeparatesFailures(string html, string expected)
    {
        Assert.False(RutrackerParser.ApplyTopicPageDetails(new TorrentDetails(), html, out string reason));
        Assert.Equal(expected, reason);
    }

    [Fact]
    public void IgnoresUnrelatedLinksAndDecodesBase32()
    {
        string link = "magnet:?dn=test&amp;xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        string html = $"<a href='{Link}' class='other'></a><a href='{link}' class='magnet-link'>";
        var t = new TorrentDetails();
        Assert.True(RutrackerParser.ApplyTopicPageDetails(t, html, out string reason));
        Assert.Null(reason);
        Assert.Equal(link.Replace("&amp;", "&"), t.magnet);
    }

    [Fact]
    public void RepeatedIdenticalAnchorsAreSafe()
    {
        Assert.True(RutrackerParser.ApplyTopicPageDetails(new TorrentDetails(), Anchor + Anchor));
    }

    [Fact]
    public void FailedUpdatePreservesTimestamp()
    {
        var t = new TorrentDetails { magnet = "previous", createTime = DateTime.UnixEpoch };
        string html = "<a class=\"p-link small\" href=\"viewtopic.php?t=42\">05-07-26 01:51</a>";
        Assert.False(RutrackerParser.ApplyTopicPageDetails(t, html));
        Assert.Equal(DateTime.UnixEpoch, t.createTime);
        Assert.Equal("previous", t.magnet);
    }
}
